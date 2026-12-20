import * as ort from '../paddle/package/dist/ort.wasm.min.mjs';

const WIDTH = 320;
const HEIGHT = 448;
const MODELS = Object.freeze({original: 'alignment.onnx', robust: 'alignment-robust.onnx'});
const sessions = new Map();

async function loadModel(kind) {
  if (!sessions.has(kind)) {
    const promise = (async () => {
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      ort.env.wasm.wasmPaths = new URL('../paddle/package/dist/', import.meta.url).href;
      const response = await fetch(new URL(MODELS[kind], import.meta.url));
      if (!response.ok) throw new Error(`Unable to load alignment model (${response.status})`);
      return ort.InferenceSession.create(new Uint8Array(await response.arrayBuffer()), {executionProviders: ['wasm']});
    })();
    sessions.set(kind, promise);
    promise.catch(() => sessions.delete(kind));
  }
  return sessions.get(kind);
}

function inputPixels(image) {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext('2d', {willReadFrequently: true});
  context.fillStyle = 'white';
  context.fillRect(0, 0, WIDTH, HEIGHT);
  context.drawImage(image, 0, 0, WIDTH, HEIGHT);
  const rgba = context.getImageData(0, 0, WIDTH, HEIGHT).data;
  const pixels = new Float32Array(WIDTH * HEIGHT);
  for (let i = 0; i < pixels.length; i++) {
    const at = i * 4;
    pixels[i] = (rgba[at] * .299 + rgba[at + 1] * .587 + rgba[at + 2] * .114) / 127.5 - 1;
  }
  return pixels;
}

function decodeHeatmaps(output) {
  const [batch, corners, height, width] = output.dims;
  if (batch !== 1 || corners !== 4 || !height || !width) throw new Error('Unexpected alignment output dimensions');
  const data = output.data;
  return Array.from({length: 4}, (_, corner) => {
    const offset = corner * height * width;
    let peak = 0;
    for (let i = 1; i < height * width; i++) if (data[offset + i] > data[offset + peak]) peak = i;
    const y = Math.floor(peak / width), x = peak % width;
    const maximum = data[offset + peak];
    let mass = 0, xx = 0, yy = 0;
    for (let v = Math.max(0, y - 2); v <= Math.min(height - 1, y + 2); v++) {
      for (let u = Math.max(0, x - 2); u <= Math.min(width - 1, x + 2); u++) {
        const weight = Math.exp(data[offset + v * width + u] - maximum);
        mass += weight;
        xx += weight * u;
        yy += weight * v;
      }
    }
    return {x: xx / mass / width, y: yy / mass / height};
  });
}

export async function predictCorners(image, kind = 'original') {
  if (!Object.hasOwn(MODELS, kind)) throw new Error('Unknown alignment model');
  const model = await loadModel(kind);
  const input = new ort.Tensor('float32', inputPixels(image), [1, 1, HEIGHT, WIDTH]);
  const output = await model.run({[model.inputNames[0]]: input});
  return decodeHeatmaps(output[model.outputNames[0]]);
}

function distance(a, b) {
  const {col, row} = globalThis.BridgePhotoGrid.scoreScale(a);
  return a.reduce((total, p, i) => total + Math.hypot(
    (p.x - b[i].x) / Math.max(.02, Math.abs(col)),
    (p.y - b[i].y) / Math.max(.01, Math.abs(row))), 0) / a.length;
}

function nearlySame(a, b, threshold = .002) {
  return a.every((p, i) => Math.max(Math.abs(p.x - b[i].x), Math.abs(p.y - b[i].y)) < threshold);
}

export async function modelCandidates(image, geometry, bitmap, kind = 'original') {
  const grid = globalThis.BridgePhotoGrid;
  const direct = await predictCorners(image, kind);
  if (direct.some(({x, y}) => !Number.isFinite(x) || !Number.isFinite(y))) return [];
  const ranked = geometry.filter(candidate => grid.validScoreCorners(candidate.corners))
    .sort((a, b) => distance(direct, a.corners) - distance(direct, b.corners));
  const candidates = [];
  function add(corners, numberCorners, source) {
    if (!grid.validScoreCorners(corners) || !grid.validScoreCorners(numberCorners)) return;
    if (candidates.some(other => nearlySame(other.corners, corners) && nearlySame(other.numberCorners, numberCorners))) return;
    candidates.push({corners, numberCorners, source: `${kind}-${source}`});
  }
  const closest = ranked[0];
  if (closest) {
    add(closest.corners, closest.numberCorners, 'geometry');
    add(closest.corners, grid.scoreNumberCorners(closest.corners), 'geometry-projected');
  }
  for (const [label, base] of [['assisted', closest?.corners], ['direct', direct]]) {
    if (!grid.validScoreCorners(base)) continue;
    for (const candidate of grid.refineScoreGrid(bitmap, base)) {
      add(candidate.corners, candidate.numberCorners, `lattice-${label}`);
    }
  }
  for (const candidate of ranked.slice(1, 6)) {
    add(candidate.corners, grid.scoreNumberCorners(candidate.corners), 'geometry-projected');
  }
  return candidates.slice(0, 28);
}
