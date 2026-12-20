import * as ort from './package/dist/ort.wasm.min.mjs';

const ASSET_BASE = new URL('./', import.meta.url);
const HEIGHT = 48;
const WIDTH = 160;
const PER_IMAGE = 3 * HEIGHT * WIDTH;
const BATCH = 12;

const LEGAL_TEXT = {
  declarer: Array.from('NESW', (suit) => [suit, suit.toLowerCase()]),
  contract: [
    ['AP', 'ap', 'PASS', 'pass'],
    ...Array.from({ length: 7 }, (_, i) => i + 1).flatMap((level) =>
      ['C', 'D', 'H', 'S', 'NT'].flatMap((strain) =>
        ['', 'X', 'XX'].map((doubling) => {
          const contract = `${level}${strain}${doubling}`;
          return strain === 'NT'
            ? [contract, contract.toLowerCase(), `${level}N${doubling}`, `${level}n${doubling.toLowerCase()}`]
            : [contract, contract.toLowerCase(), `${level}${strain}${doubling.toLowerCase()}`];
        })
      )
    ),
  ],
  lead: Array.from('SHDC').flatMap((suit) =>
    Array.from('AKQJT98765432X', (rank) => {
      const text = suit + rank;
      return [text, text.toLowerCase(), suit + rank.toLowerCase()];
    })
  ),
  result: [
    ['=', '＝', '0'],
    ...Array.from({ length: 6 }, (_, i) => [`+${i + 1}`]),
    ...Array.from({ length: 13 }, (_, i) => [`-${i + 1}`, `−${i + 1}`, `–${i + 1}`]),
  ],
};

function cacheAliases(classes) {
  const codes = new Map(classes.map((character, i) => [character, i]));
  return Object.fromEntries(Object.entries(LEGAL_TEXT).map(([field, entries]) => [
    field,
    entries.map(([label, ...variants]) => [
      label,
      [...new Set([label, ...variants])].map((alias) => Array.from(alias, (character) => codes.get(character)))
        .filter((output) => output.every((code) => code !== undefined && code !== 0)),
    ]),
  ]));
}

function ctcPath(logProbabilities, steps, alphabetSize, digits) {
  const states = digits.length * 2 + 1;
  const labels = new Int32Array(states);
  for (let i = 0; i < digits.length; i++) labels[i * 2 + 1] = digits[i];
  let previous = new Float32Array(states).fill(-Infinity);
  let next = new Float32Array(states);
  previous[0] = logProbabilities[0];
  previous[1] = logProbabilities[labels[1]];
  for (let t = 1; t < steps; t++) {
    const offset = t * alphabetSize;
    for (let s = 0; s < states; s++) {
      const symbol = labels[s];
      const previousState = s > 0 ? previous[s - 1] : -Infinity;
      const canSkip = s > 1 && symbol !== 0 && symbol !== labels[s - 2];
      const skipState = canSkip ? previous[s - 2] : -Infinity;
      next[s] = logProbabilities[offset + symbol] + Math.max(previous[s], previousState, skipState);
    }
    [previous, next] = [next, previous];
  }
  return Math.max(previous[states - 1], previous[states - 2]);
}

function decode(probabilities, steps, classes, fieldAliases, alternateAliases) {
  const alphabetSize = classes.length;
  const log = Float32Array.from(probabilities, (p) => Math.log(Math.max(1e-12, p)));
  let raw = '';
  let previous = 0;
  let glyphCount = 0;
  let glyphConfidence = 0;
  let bestPath = 0;
  for (let t = 0; t < steps; t++) {
    const start = t * alphabetSize;
    let best = 0;
    for (let j = 1; j < alphabetSize; j++) {
      if (probabilities[start + j] > probabilities[start + best]) best = j;
    }
    if (best !== 0 && best !== previous) {
      raw += classes[best];
      glyphConfidence += probabilities[start + best];
      glyphCount++;
    }
    bestPath += log[start + best];
    previous = best;
  }
  function rank(entries) {
    return (entries ?? []).map(([value, spellings]) => ({
      text: value,
      score: Math.exp(Math.min(0, Math.max(...spellings.map((codes) => ctcPath(log, steps, alphabetSize, codes))) - bestPath)),
    })).sort((a, b) => b.score - a.score).slice(0, 4);
  }
  return {text: raw.trim(), confidence: glyphCount ? glyphConfidence / glyphCount : 0,
    candidates: rank(fieldAliases), alternate: alternateAliases && rank(alternateAliases)};
}

export async function createPaddleRecognizer(model, suppliedClasses) {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = new URL('./package/dist/', ASSET_BASE).href;
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  const classes = [...suppliedClasses, ' '];
  const aliases = cacheAliases(classes);
  return {
    async infer(pixels, fields) {
      const count = fields.length;
      if (!count) return [];
      const input = new ort.Tensor('float32', pixels, [count, 3, HEIGHT, WIDTH]);
      const output = await session.run({ [session.inputNames[0]]: input });
      const { data, dims: [, steps, classCount] } = output[session.outputNames[0]];
      if (classCount !== classes.length) throw new Error(`OCR dictionary has ${classes.length}, model expects ${classCount}`);
      return fields.map((field, i) => {
        const offset = i * steps * classCount;
        const probabilities = data.subarray(offset, offset + steps * classCount);
        const opposite = field === 'contract' ? aliases.declarer : field === 'declarer' ? aliases.contract : undefined;
        return decode(probabilities, steps, classes, aliases[field], opposite);
      });
    },
  };
}

function canvas(w, h) {
  const element = document.createElement('canvas');
  element.width = w;
  element.height = h;
  return element;
}

function percentile(pixels, q) {
  const counts = new Uint32Array(256);
  for (const pixel of pixels) counts[pixel]++;
  let count = 0;
  for (let i = 0; i < counts.length; i++) {
    count += counts[i];
    if (count > (pixels.length - 1) * q) return i;
  }
  return 255;
}

function cropSource(source, variant) {
  const { width, height } = source;
  if (variant === 'raw') return { source, x: 0, y: 0, width, height };
  const normalized = canvas(width, height);
  const context = normalized.getContext('2d', { willReadFrequently: true });
  context.drawImage(source, 0, 0);
  const colors = context.getImageData(0, 0, width, height);
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) {
    const offset = 4 * i;
    const alpha = colors.data[offset + 3] / 255;
    gray[i] = Math.round((0.299 * colors.data[offset] + 0.587 * colors.data[offset + 1] +
      0.114 * colors.data[offset + 2]) * alpha + (1 - alpha) * 255);
  }
  const background = percentile(gray, 0.5);
  const cutoff = Math.min(background - 17, (background + percentile(gray, 0.05)) / 2);
  const rows = new Uint16Array(height);
  const columns = new Uint16Array(width);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (gray[y * width + x] < cutoff) {
        rows[y]++;
        columns[x]++;
      }
    }
  }
  for (let y = 0; y < height; y++) {
    if (rows[y] / width > 0.57 && (y < height * 0.26 || y > height * 0.74)) {
      gray.fill(background, Math.max(0, y - 1) * width, Math.min(height, y + 2) * width);
    }
  }
  for (let x = 0; x < width; x++) {
    if (columns[x] / height > 0.62 && (x < width * 0.24 || x > width * 0.76)) {
      for (let y = 0; y < height; y++) {
        gray.fill(background, y * width + Math.max(0, x - 1), y * width + Math.min(width, x + 2));
      }
    }
  }
  let x0 = width;
  let x1 = 0;
  let y0 = height;
  let y1 = 0;
  let ink = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pixel = gray[y * width + x];
      if (pixel < cutoff) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
        ink++;
      }
      const value = variant === 'gray' ? 255 - (background - pixel) * 2.2 : pixel;
      const offset = 4 * (y * width + x);
      colors.data[offset] = value;
      colors.data[offset + 1] = value;
      colors.data[offset + 2] = value;
      colors.data[offset + 3] = 255;
    }
  }
  if (ink <= 3) return { source, x: 0, y: 0, width, height };
  context.putImageData(colors, 0, 0);
  x0 = Math.max(0, x0 - 5);
  y0 = Math.max(0, y0 - 5);
  x1 = Math.min(width, x1 + 6);
  y1 = Math.min(height, y1 + 6);
  return { source: normalized, x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function toPixels(input, variant, output, at) {
  const { source, x, y, width, height } = cropSource(input, variant);
  const resizedWidth = Math.min(WIDTH, Math.max(1, Math.ceil(HEIGHT * width / height)));
  const resized = canvas(resizedWidth, HEIGHT);
  const context = resized.getContext('2d', { willReadFrequently: true });
  context.fillStyle = '#fff';
  context.fillRect(0, 0, resizedWidth, HEIGHT);
  context.drawImage(source, x, y, width, height, 0, 0, resizedWidth, HEIGHT);
  const rgba = context.getImageData(0, 0, resizedWidth, HEIGHT).data;
  for (let yy = 0; yy < HEIGHT; yy++) {
    for (let xx = 0; xx < resizedWidth; xx++) {
      const pixel = (yy * resizedWidth + xx) * 4;
      const target = at + yy * WIDTH + xx;
      output[target] = rgba[pixel + 2] / 127.5 - 1;
      output[target + HEIGHT * WIDTH] = rgba[pixel + 1] / 127.5 - 1;
      output[target + 2 * HEIGHT * WIDTH] = rgba[pixel] / 127.5 - 1;
    }
  }
}

let ready;

async function browserRecognizer() {
  if (!ready) {
    ready = Promise.all([
      fetch(new URL('./en_PP-OCRv5_rec_mobile.onnx', ASSET_BASE)).then((r) => {
        if (!r.ok) throw new Error(`OCR model download returned HTTP ${r.status}`);
        return r.arrayBuffer();
      }),
      fetch(new URL('./char-dict.json', ASSET_BASE)).then((r) => r.json()),
    ]).then(([model, characters]) => createPaddleRecognizer(model, characters))
      .catch((error) => {
        ready = undefined;
        throw error;
      });
  }
  return ready;
}

/**
 * Candidates are observations for review. Scores are relative CTC path strengths,
 * not the probability that a field is correct.
 */
export async function recognizeBridgeCrops(items, { variants = ['raw', 'gray'], progress } = {}) {
  if (!items.length) return [];
  const engine = await browserRecognizer();
  const output = items.map(({ id }) => ({ id, variants: {} }));
  let processed = 0;
  for (const variant of variants) {
    for (let offset = 0; offset < items.length; offset += BATCH) {
      const group = items.slice(offset, offset + BATCH);
      const pixels = new Float32Array(PER_IMAGE * group.length);
      group.forEach(({ source }, i) => toPixels(source, variant, pixels, i * PER_IMAGE));
      const observations = await engine.infer(pixels, group.map(({ field }) => field));
      observations.forEach((reading, i) => {
        output[offset + i].variants[variant] = reading;
      });
      processed += group.length;
      progress?.(processed / (items.length * variants.length));
    }
  }
  return output;
}
