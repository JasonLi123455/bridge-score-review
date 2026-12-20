import { createPaddleRecognizer, toPixels } from './paddle-recognizer.mjs?v=7';

const HEIGHT = 48;
const WIDTH = 160;
const PER_IMAGE = 3 * HEIGHT * WIDTH;
const BATCH = 12;
const DEFAULT_ASSETS = ['PP-OCRv6-tiny-rec.onnx', 'ppocrv6-tiny-dict.json'];
const recognizers = new Map();

function getRecognizer(assets) {
  const key = assets.join('\n');
  if (!recognizers.has(key)) {
    const [weights, dictionary] = assets;
    const load = async (name, decode) => {
      const response = await fetch(new URL(name, import.meta.url));
      if (!response.ok) throw new Error(`Second OCR model asset ${name}: HTTP ${response.status}`);
      return response[decode]();
    };
    const promise = Promise.all([load(weights, 'arrayBuffer'), load(dictionary, 'json')])
      .then(([model, classes]) => createPaddleRecognizer(model, classes));
    recognizers.set(key, promise);
    void promise.catch(() => recognizers.delete(key));
  }
  return recognizers.get(key);
}

export async function recognizeSecondCrops(items, {assets = DEFAULT_ASSETS, variant = 'raw', progress} = {}) {
  if (!items.length) return [];
  const recognizer = await getRecognizer(assets);
  const output = [];
  for (let offset = 0; offset < items.length; offset += BATCH) {
    const group = items.slice(offset, offset + BATCH);
    const pixels = new Float32Array(group.length * PER_IMAGE);
    group.forEach(({source}, i) => toPixels(source, variant, pixels, i * PER_IMAGE));
    const results = await recognizer.infer(pixels, group.map(({field}) => field));
    group.forEach(({id}, i) => output.push({id, variants: {second: results[i]}}));
    progress?.(output.length / items.length);
  }
  return output;
}
