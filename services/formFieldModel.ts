/**
 * The form-field detector behind Make Fillable's "Detect fields": FFDetr (RF-DETR Medium, Apache-2.0),
 * int8, one pass per page at 768 × 768. Pure functions only, so the worker, the screen and Node tests
 * share them. Research and scores: output/web/fillable-detect-2026-12-18/ffdetr/REPORT.md.
 */
import type { PageRect } from './fillableForms.ts';

export interface HostedFile {
  /** The name on the website, under the model base (the hash keeps an old copy from being served). */
  path: string;
  /** SHA-256 of the file once unzipped: what is checked, stored and run. */
  sha256: string;
  /** Bytes on the wire (gzip). */
  downloadBytes: number;
}

/** The detector and the onnxruntime-web 1.31.1 WebAssembly it runs on. Neither is in dist/ or the apps. */
export const MODEL_FILE: HostedFile = {
  path: 'ffdetr-768-int8-b8360868.onnx.gz',
  sha256: 'b8360868b16dc4c9202f065b76b9d9ac3b5530be608ab4f8a2c6d81d13305635',
  downloadBytes: 25_297_760,
};
export const RUNTIME_FILE: HostedFile = {
  path: 'ort-wasm-simd-threaded-1.31.1-4b884c20.wasm.gz',
  sha256: '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d',
  downloadBytes: 3_792_479,
};
export const DETECTOR_DOWNLOAD_BYTES = MODEL_FILE.downloadBytes + RUNTIME_FILE.downloadBytes;

export const MODEL_INPUT = 768;
/** The page is drawn with its long side at this size, then shrunk: drawing straight at 768 loses accuracy. */
export const RENDER_LONG_SIDE = 1600;
export const MIN_SCORE = 0.4;
export const NMS_IOU = 0.5;
/** All suggestions in one Detect, over every page (was 80: a long form lost most of its fields). */
export const SUGGESTION_CAP = 300;

/** The name a field gets when none is typed: "text_3" for the third field, or the next number no field has. */
export const automaticFieldName = (kind: string, taken: readonly string[]): string => {
  const used = new Set(taken.map((name) => name.toLowerCase()));
  let number = taken.length + 1;
  while (used.has(`${kind}_${number}`)) number += 1;
  return `${kind}_${number}`;
};

const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

export type Turn = 0 | 90 | 180 | 270;

/** The page's main reading direction, from the text lines' own turn, weighted by their length. */
export const pageTurn = (lines: ReadonlyArray<{ text: string; readingTurn?: number }>): Turn => {
  const weight = new Map<number, number>();
  for (const line of lines) weight.set(line.readingTurn || 0, (weight.get(line.readingTurn || 0) || 0) + line.text.length);
  let best = 0;
  let most = -1;
  for (const [turn, value] of weight) if (value > most) { most = value; best = turn; }
  return (best === 90 || best === 180 || best === 270 ? best : 0);
};

/** How far to turn the picture clockwise so the text reads upright. */
export const uprightTurn = (turn: Turn): Turn => ((360 - turn) % 360) as Turn;

/** RGBA pixels turned clockwise by a quarter-turn multiple (lossless). */
export const rotatePixels = (pixels: ArrayLike<number>, width: number, height: number, clockwise: Turn) => {
  if (clockwise === 0) return { pixels, width, height };
  const swap = clockwise !== 180;
  const outWidth = swap ? height : width;
  const outHeight = swap ? width : height;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [dx, dy] = clockwise === 90 ? [height - 1 - y, x] : clockwise === 180 ? [width - 1 - x, height - 1 - y] : [y, width - 1 - x];
      const source = (y * width + x) * 4;
      const target = (dy * outWidth + dx) * 4;
      out[target] = pixels[source]; out[target + 1] = pixels[source + 1]; out[target + 2] = pixels[source + 2]; out[target + 3] = pixels[source + 3];
    }
  }
  return { pixels: out, width: outWidth, height: outHeight };
};

/** A box found on a picture turned `clockwise`, back on the page as shown (fractions). */
export const unturnRect = (rect: PageRect, clockwise: Turn): PageRect => {
  const { x, y, width, height } = rect;
  if (clockwise === 90) return { x: y, y: 1 - (x + width), width: height, height: width };
  if (clockwise === 180) return { x: 1 - (x + width), y: 1 - (y + height), width, height };
  if (clockwise === 270) return { x: 1 - (y + height), y: x, width: height, height: width };
  return { x, y, width, height };
};

/**
 * Shrinks RGBA pixels, stretched, to size × size with an antialiased triangle filter widened by the
 * scale (what torchvision and Pillow do), and returns ImageNet-normalised planes (NCHW, RGB).
 */
export const modelInput = (pixels: ArrayLike<number>, width: number, height: number, size = MODEL_INPUT): Float32Array => {
  const weights = (n: number, out: number) => {
    const scale = n / out;
    const support = Math.max(1, scale);
    return Array.from({ length: out }, (_, o) => {
      const centre = (o + 0.5) * scale;
      const lo = Math.max(0, Math.floor(centre - support));
      const hi = Math.min(n, Math.ceil(centre + support));
      const taps: number[] = [];
      let total = 0;
      for (let i = lo; i < hi; i += 1) { const v = Math.max(0, 1 - Math.abs((i + 0.5 - centre) / support)); taps.push(v); total += v; }
      return { lo, taps: taps.map((v) => v / total) };
    });
  };
  // Across first (each row to `size` columns), then down.
  const across = weights(width, size);
  const rows = new Float32Array(size * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let o = 0; o < size; o += 1) {
      const { lo, taps } = across[o];
      let r = 0; let g = 0; let b = 0;
      for (let k = 0; k < taps.length; k += 1) {
        const index = (y * width + lo + k) * 4;
        r += taps[k] * pixels[index]; g += taps[k] * pixels[index + 1]; b += taps[k] * pixels[index + 2];
      }
      const target = (y * size + o) * 3;
      rows[target] = r; rows[target + 1] = g; rows[target + 2] = b;
    }
  }
  const down = weights(height, size);
  const plane = size * size;
  const out = new Float32Array(3 * plane);
  for (let o = 0; o < size; o += 1) {
    const { lo, taps } = down[o];
    for (let x = 0; x < size; x += 1) {
      let r = 0; let g = 0; let b = 0;
      for (let k = 0; k < taps.length; k += 1) {
        const index = ((lo + k) * size + x) * 3;
        r += taps[k] * rows[index]; g += taps[k] * rows[index + 1]; b += taps[k] * rows[index + 2];
      }
      // Rounded to whole grey levels, as an 8-bit picture would be.
      const target = o * size + x;
      out[target] = (Math.min(255, Math.max(0, Math.round(r))) / 255 - MEAN[0]) / STD[0];
      out[plane + target] = (Math.min(255, Math.max(0, Math.round(g))) / 255 - MEAN[1]) / STD[1];
      out[2 * plane + target] = (Math.min(255, Math.max(0, Math.round(b))) / 255 - MEAN[2]) / STD[2];
    }
  }
  return out;
};

export type ModelClass = 'text' | 'choice' | 'signature';
const CLASSES: ModelClass[] = ['text', 'choice', 'signature'];
export interface ModelBox extends PageRect { cls: ModelClass; score: number }

const iou = (a: PageRect, b: PageRect) => {
  const w = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const h = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const inter = w * h;
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
};

/**
 * dets [1, Q, 4] (centre x, centre y, width, height, 0–1) and logits [1, Q, classes]: the best of the
 * first three classes per query, as a sigmoid score; then class-agnostic NMS, best score first.
 */
export const decodeDetections = (dets: ArrayLike<number>, logits: ArrayLike<number>, classes: number, { minScore = MIN_SCORE, nmsIou = NMS_IOU } = {}): ModelBox[] => {
  const found: ModelBox[] = [];
  for (let i = 0; i < dets.length / 4; i += 1) {
    let best = -Infinity;
    let cls = 0;
    for (let c = 0; c < 3; c += 1) { const v = logits[i * classes + c]; if (v > best) { best = v; cls = c; } }
    const score = 1 / (1 + Math.exp(-best));
    if (score < minScore) continue;
    const [cx, cy, w, h] = [dets[i * 4], dets[i * 4 + 1], dets[i * 4 + 2], dets[i * 4 + 3]];
    found.push({ x: cx - w / 2, y: cy - h / 2, width: w, height: h, cls: CLASSES[cls], score });
  }
  found.sort((a, b) => b.score - a.score);
  const kept: ModelBox[] = [];
  for (const box of found) if (!kept.some((other) => iou(other, box) > nmsIou)) kept.push(box);
  return kept;
};

/** What a model box becomes in the editor: a text field or a checkbox; a signature is a text field named "signature". */
export const suggestionKind = (cls: ModelClass): { kind: 'text' | 'checkbox'; name?: string } => (
  cls === 'choice' ? { kind: 'checkbox' } : cls === 'signature' ? { kind: 'text', name: 'signature' } : { kind: 'text' }
);

/** A box clipped to the page. */
export const clipToPage = (rect: PageRect): PageRect => {
  const x = Math.max(0, Math.min(1, rect.x));
  const y = Math.max(0, Math.min(1, rect.y));
  return { x, y, width: Math.max(0, Math.min(1, rect.x + rect.width) - x), height: Math.max(0, Math.min(1, rect.y + rect.height) - y) };
};

export interface ModelOutput { dets: ArrayLike<number>; logits: ArrayLike<number>; classes: number }

/** One onnxruntime session as a function (the worker and the Node test use the same one). */
export const sessionRunner = (
  ort: { Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => unknown },
  session: { inputNames: readonly string[]; outputNames: readonly string[]; run(feeds: Record<string, unknown>): Promise<Record<string, { dims: readonly number[]; data: unknown }>> },
) => async (input: Float32Array): Promise<ModelOutput> => {
  const result = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, MODEL_INPUT, MODEL_INPUT]) });
  const outputs = session.outputNames.map((name) => result[name]);
  const dets = outputs.find((output) => output.dims[output.dims.length - 1] === 4);
  const logits = outputs.find((output) => output !== dets);
  if (!dets || !logits) throw new Error('unexpected detector outputs');
  return { dets: dets.data as ArrayLike<number>, logits: logits.data as ArrayLike<number>, classes: logits.dims[logits.dims.length - 1] };
};

/** A page picture (RGBA, drawn as shown) to boxes on the page as shown: turned upright, shrunk, run, decoded and turned back. */
export const detectPicture = async (
  run: (input: Float32Array) => Promise<ModelOutput>,
  pixels: ArrayLike<number>,
  width: number,
  height: number,
  turn: Turn,
): Promise<ModelBox[]> => {
  const clockwise = uprightTurn(turn);
  const upright = rotatePixels(pixels, width, height, clockwise);
  const output = await run(modelInput(upright.pixels, upright.width, upright.height));
  return decodeDetections(output.dets, output.logits, output.classes)
    .map((box) => ({ ...box, ...clipToPage(unturnRect(box, clockwise)) }))
    .filter((box) => box.width > 0 && box.height > 0);
};

/** Messages between the screen and the detector worker. */
export type ModelRequest =
  | { type: 'load'; model: ArrayBuffer; runtime: ArrayBuffer }
  | { type: 'detect'; id: number; pixels: Uint8ClampedArray; width: number; height: number; turn: Turn };
export type ModelReply =
  | { type: 'ready' }
  | { type: 'boxes'; id: number; boxes: ModelBox[]; ms: number }
  | { type: 'error'; id?: number; message: string };
