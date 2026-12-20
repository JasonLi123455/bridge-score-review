import * as ort from '../paddle/package/dist/ort.wasm.min.mjs';

// The normalization matches the training pipeline's grayscale, component cleanup,
// ink-positive 40×96 viewport, and Pillow bilinear resampling.
const HEIGHT = 40;
const WIDTH = 96;
const FIELDS = ['contract', 'declarer', 'lead', 'result'];
const GRAMMAR = {
  contract: [['1','2','3','4','5','6','7','AP',''], ['C','D','H','S','NT',''], ['','X','XX']],
  declarer: [['N','E','S','W','']],
  lead: [['C','D','H','S',''], [...'AKQJT23456789X','']],
  result: [['=','', ...Array.from({length:6}, (_,i)=>`+${i+1}`), ...Array.from({length:13}, (_,i)=>`-${i+1}`)]],
};
const sessionPromises = new Map();

function percentile(values, q) {
  const sorted = Float32Array.from(values);
  sorted.sort();
  const position = (sorted.length - 1) * q;
  const left = Math.floor(position), right = Math.ceil(position);
  return sorted[left] + (sorted[right] - sorted[left]) * (position - left);
}

function cleanInk(signal, w, h, threshold) {
  const labels = new Int32Array(signal.length);
  const queue = new Int32Array(signal.length);
  const areas = [0];
  let largest = 0;
  for (let seed = 0; seed < signal.length; seed += 1) {
    if (labels[seed] || signal[seed] < threshold) continue;
    const id = areas.length;
    let head = 0, tail = 1;
    queue[0] = seed;
    labels[seed] = id;
    while (head < tail) {
      const at = queue[head++];
      const x = at % w, y = (at - x) / w;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny += 1) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx += 1) {
          const next = ny * w + nx;
          if (!labels[next] && signal[next] >= threshold) {
            labels[next] = id;
            queue[tail++] = next;
          }
        }
      }
    }
    areas.push(tail);
    largest = Math.max(largest, tail);
  }
  const minimum = Math.max(3, largest * .035);
  const mask = new Uint8Array(signal.length);
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  const active = [];
  for (let i = 0; i < labels.length; i += 1) {
    if (!labels[i] || areas[labels[i]] < minimum) continue;
    mask[i] = 1;
    active.push(signal[i]);
    const x = i % w, y = (i - x) / w;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y);
    x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1);
  }
  return {mask, active, x0, y0, x1, y1};
}

function roundEven(value) {
  const floor = Math.floor(value);
  if (value - floor === .5) return floor % 2 ? floor + 1 : floor;
  return Math.round(value);
}

// Pillow's uint8 resampling uses 22-bit normalized coefficients and rounds after
// each axis. The triangular filter widens during downsampling to anti-alias ink.
const RESAMPLE_PRECISION = 2 ** 22;
function bilinearWeights(input, output) {
  const scale = input / output;
  const filterScale = Math.max(1, scale);
  return Array.from({length: output}, (_, i) => {
    const center = (i + .5) * scale;
    const start = Math.max(0, Math.trunc(center - filterScale + .5));
    const end = Math.min(input, Math.trunc(center + filterScale + .5));
    const raw = Array.from({length: end - start}, (_, j) =>
      Math.max(0, 1 - Math.abs((start + j + .5 - center) / filterScale)));
    const total = raw.reduce((a, b) => a + b, 0);
    return {start, weights: raw.map(value => Math.floor(value / total * RESAMPLE_PRECISION + .5))};
  });
}

function resizeBilinear(source, sw, sh, dw, dh) {
  if (sw === dw && sh === dh) return source;
  const xWeights = bilinearWeights(sw, dw);
  const horizontal = new Uint8Array(dw * sh);
  for (let y = 0; y < sh; y += 1) {
    for (let x = 0; x < dw; x += 1) {
      const {start, weights} = xWeights[x];
      let sum = RESAMPLE_PRECISION / 2;
      for (let j = 0; j < weights.length; j += 1) sum += source[y * sw + start + j] * weights[j];
      horizontal[y * dw + x] = Math.min(255, Math.floor(sum / RESAMPLE_PRECISION));
    }
  }
  const yWeights = bilinearWeights(sh, dh);
  const output = new Uint8Array(dw * dh);
  for (let y = 0; y < dh; y += 1) {
    const {start, weights} = yWeights[y];
    for (let x = 0; x < dw; x += 1) {
      let sum = RESAMPLE_PRECISION / 2;
      for (let j = 0; j < weights.length; j += 1) sum += horizontal[(start + j) * dw + x] * weights[j];
      output[y * dw + x] = Math.min(255, Math.floor(sum / RESAMPLE_PRECISION));
    }
  }
  return output;
}

export function normalizeRgba(rgba, w, h) {
  const output = new Uint8Array(WIDTH * HEIGHT);
  if (!w || !h || rgba.length !== w * h * 4) return output;
  const gray = new Float32Array(w * h);
  for (let i = 0; i < gray.length; i += 1) {
    const at = i * 4;
    // Pillow RGB -> L fixed-point coefficients, not canvas luminance weights.
    gray[i] = (rgba[at] * 19595 + rgba[at+1] * 38470 + rgba[at+2] * 7471 + 32768) >> 16;
  }
  const background = Math.fround(percentile(gray, .88));
  const signal = Float32Array.from(gray, value => Math.max(0, Math.fround(background - value)));
  const threshold = Math.max(18, Math.min(60, percentile(signal, .95) * .34));
  const {mask, active, x0, y0, x1, y1} = cleanInk(signal, w, h, threshold);
  if (active.length < 4) return output;
  const denominator = Math.fround(Math.max(48, percentile(active, .85)));
  const sw = x1 - x0, sh = y1 - y0;
  const crop = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y += 1) {
    for (let x = 0; x < sw; x += 1) {
      const at = (y + y0) * w + x + x0;
      if (mask[at]) {
        const ink = Math.min(1, Math.fround(signal[at] / denominator));
        crop[y * sw + x] = Math.floor(Math.fround(ink * 255));
      }
    }
  }
  const scale = Math.min((WIDTH - 8) / sw, (HEIGHT - 8) / sh);
  const dw = Math.max(1, roundEven(sw * scale)), dh = Math.max(1, roundEven(sh * scale));
  const resized = resizeBilinear(crop, sw, sh, dw, dh);
  const offsetX = Math.floor((WIDTH - dw) / 2), offsetY = Math.floor((HEIGHT - dh) / 2);
  for (let y = 0; y < dh; y += 1) output.set(resized.subarray(y * dw, (y+1) * dw), (y+offsetY)*WIDTH+offsetX);
  return output;
}

function normalizeCanvas(source) {
  const context = source.getContext('2d', {willReadFrequently: true});
  const pixels = context.getImageData(0, 0, source.width, source.height).data;
  return normalizeRgba(pixels, source.width, source.height);
}

function legalValues(field) {
  if (field === 'contract') {
    return ['', 'AP', ...GRAMMAR.contract[0].slice(0, 7).flatMap(level =>
      GRAMMAR.contract[1].slice(0, -1).flatMap(strain => GRAMMAR.contract[2].map(double => level+strain+double)))];
  }
  if (field === 'lead') return ['', ...GRAMMAR.lead[0].slice(0, -1).flatMap(suit => GRAMMAR.lead[1].map(rank => suit+rank))];
  return GRAMMAR[field][0];
}

function tokenIndices(field, value) {
  let parts = [value];
  if (field === 'contract') {
    if (!value || value === 'AP') parts = [value, '', ''];
    else {
      const rest = value.slice(1);
      const strain = rest.startsWith('NT') ? 'NT' : rest[0];
      parts = [value[0], strain, rest.slice(strain.length)];
    }
  } else if (field === 'lead') parts = [value.slice(0, 1), value.slice(1)];
  return parts.map((token, i) => GRAMMAR[field][i].indexOf(token));
}

const CANDIDATES = Object.fromEntries(FIELDS.map(field => [field, legalValues(field).map(value => ({value, tokens:tokenIndices(field, value)}))]));

function decodeLogits(field, outputs, batchSize) {
  const heads = GRAMMAR[field].map((tokens, i) => {
    const head = outputs[`head_${i}`];
    if (!head || head.dims[0] !== batchSize || head.dims[1] !== tokens.length) throw Error('Unexpected specialist OCR output.');
    return head.data;
  });
  return Array.from({length: batchSize}, (_, row) => {
    const probabilities = heads.map((head, i) => {
      const length = GRAMMAR[field][i].length;
      const logits = head.slice(row * length, (row + 1) * length);
      const maximum = Math.max(...logits);
      const denominator = logits.reduce((sum, value) => sum + Math.exp(value-maximum), 0);
      return Float64Array.from(logits, value => Math.exp(value-maximum) / denominator);
    });
    let prediction = '', confidence = -1;
    for (const {value, tokens} of CANDIDATES[field]) {
      const probability = tokens.reduce((product, token, i) => product * probabilities[i][token], 1);
      if (probability > confidence) { prediction = value; confidence = probability; }
    }
    if (!Number.isFinite(confidence) || confidence < 0) throw Error('Invalid specialist OCR confidence.');
    return {prediction, confidence};
  });
}

async function getSession(field) {
  if (!sessionPromises.has(field)) {
    const pending = (async () => {
      // Share the same packaged local ORT implementation as the original models.
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      ort.env.wasm.wasmPaths = new URL('../paddle/package/dist/', import.meta.url).href;
      const response = await fetch(new URL(`${field}.onnx`, import.meta.url));
      if (!response.ok) throw new Error(`Specialist OCR ${field} model unavailable (${response.status})`);
      return ort.InferenceSession.create(await response.arrayBuffer(), {executionProviders: ['wasm']});
    })();
    sessionPromises.set(field, pending);
    pending.catch(() => { if (sessionPromises.get(field) === pending) sessionPromises.delete(field); });
  }
  return sessionPromises.get(field);
}

export async function recognizeSpecialistCrops(items, {progress = () => {}} = {}) {
  const output = [];
  const batchLimit = 12;
  for (const field of FIELDS) {
    const selected = items.filter(item => item.field === field);
    if (!selected.length) continue;
    const session = await getSession(field);
    for (let start = 0; start < selected.length; start += batchLimit) {
      const batch = selected.slice(start, start + batchLimit);
      const input = new Float32Array(batch.length * HEIGHT * WIDTH);
      for (const [i, item] of batch.entries()) {
        const pixels = normalizeCanvas(item.source);
        for (let j = 0; j < pixels.length; j += 1) input[i*HEIGHT*WIDTH+j] = pixels[j] / 255;
      }
      const tensor = new ort.Tensor('float32', input, [batch.length, 1, HEIGHT, WIDTH]);
      const logits = await session.run({image: tensor});
      const values = decodeLogits(field, logits, batch.length);
      for (let i = 0; i < batch.length; i += 1) output.push({id: batch[i].id, field, ...values[i]});
      progress(output.length / items.length);
    }
  }
  return output;
}
