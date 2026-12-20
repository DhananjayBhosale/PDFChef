/**
 * Make Fillable's detection pipeline in Node, for tests and the corpus score
 * (scripts/eval-form-field-detection.mjs). Only the browser parts are replaced: pdf.js draws with
 * @napi-rs/canvas instead of a page canvas, and the text lines are positioned with the same sums as
 * getPageSelectableTextLines (services/pdfBrowser.ts). Everything else is the app's own code.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { positionedTextItemsToWordTargets, sortForReading, type PositionedPdfTextItem } from '../../services/pdfTextLineGrouping.ts';
import { detectPicture, sessionRunner } from '../../services/formFieldModel.ts';
import type { DetectionPage, PageDetector } from '../../services/formFieldDetection.ts';
import type { PageRect } from '../../services/fillableForms.ts';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PDFJS = resolve(ROOT, 'node_modules/pdfjs-dist');
const { createCanvas } = createRequire(import.meta.url)('@napi-rs/canvas');

/** The local model file (git-ignored; see output/models/README.md), or null. */
export const localModelPath = () => {
  const folder = resolve(ROOT, 'output/models');
  const name = existsSync(folder) ? readdirSync(folder).find((file) => /^ffdetr-768-int8-[0-9a-f]{8}\.onnx$/.test(file)) : undefined;
  return name ? resolve(folder, name) : null;
};
export const CORPUS = resolve(ROOT, 'output/web/fillable-detect-2026-12-18/corpus');

export const openPdf = (file: string) => pdfjs.getDocument({
  data: new Uint8Array(readFileSync(file)),
  standardFontDataUrl: `${PDFJS}/standard_fonts/`,
  cMapUrl: `${PDFJS}/cmaps/`,
  cMapPacked: true,
  wasmUrl: `${PDFJS}/wasm/`,
  iccUrl: `${PDFJS}/iccs/`,
  useSystemFonts: false,
  verbosity: 0,
}).promise;

/** One page as the screen sees it: its text lines at scale 1, a renderer, and what to keep clear. */
export const detectionPage = async (pdf: any, index: number, keepClear: PageRect[] = []): Promise<DetectionPage> => {
  const page = await pdf.getPage(index + 1);
  const viewport = page.getViewport({ scale: 1 });
  const items = (await page.getTextContent()).items.flatMap((item: any): PositionedPdfTextItem[] => {
    const text = typeof item.str === 'string' ? item.str : '';
    if (!text.trim()) return [];
    const tx = pdfjs.Util.transform(viewport.transform, item.transform);
    const fontHeight = Math.max(1, Math.hypot(tx[2], tx[3]) || (item.height || 0) || 12);
    const width = Math.max(1, item.width || 0);
    const advanceLength = Math.hypot(tx[0], tx[1]);
    const advanceX = advanceLength > 0 ? tx[0] / advanceLength * width : width;
    const advanceY = advanceLength > 0 ? tx[1] / advanceLength * width : 0;
    const riseLength = Math.hypot(tx[2], tx[3]);
    const riseX = riseLength > 0 ? tx[2] / riseLength * fontHeight : 0;
    const riseY = riseLength > 0 ? tx[3] / riseLength * fontHeight : -fontHeight;
    const xs = [tx[4], tx[4] + advanceX, tx[4] + riseX, tx[4] + advanceX + riseX];
    const ys = [tx[5], tx[5] + advanceY, tx[5] + riseY, tx[5] + advanceY + riseY];
    const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return [{ text, left, top, right, bottom, height: Math.max(1, bottom - top), centerY: (top + bottom) / 2, quad: { x: tx[4], y: tx[5], advanceX, advanceY, riseX, riseY } } as PositionedPdfTextItem];
  });
  return {
    width: viewport.width,
    height: viewport.height,
    lines: positionedTextItemsToWordTargets(sortForReading(items)),
    keepClear,
    // As renderPdfPagePixels: white page, the page drawn as shown, RGBA.
    render: async (scale: number) => {
      const view = page.getViewport({ scale });
      const canvas = createCanvas(Math.max(1, Math.floor(view.width)), Math.max(1, Math.floor(view.height)));
      const context = canvas.getContext('2d');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context, canvas, viewport: view }).promise;
      context.globalCompositeOperation = 'destination-over';
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
      return { pixels: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), width, height };
    },
  };
};

/** The detector on onnxruntime-web's WebAssembly in Node (the app's runtime, not a native one). */
export const nodeDetector = async (modelPath: string, threads = 1): Promise<PageDetector & { ms: number[] }> => {
  const ort: any = await import('onnxruntime-web');
  ort.env.wasm.numThreads = threads;
  const session = await ort.InferenceSession.create(readFileSync(modelPath), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  const run = sessionRunner(ort, session);
  const ms: number[] = [];
  return {
    ms,
    detect: async (picture, turn) => {
      const started = performance.now();
      const boxes = await detectPicture(run, picture.pixels, picture.width, picture.height, turn);
      ms.push(performance.now() - started);
      return boxes;
    },
  };
};

/* Scoring as the research harness does it: one-to-one greedy matching per page at IoU >= 0.5. */
const iou = (a: PageRect, b: PageRect) => {
  const w = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const h = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const inter = w * h;
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
};
export const matchPage = (predictions: PageRect[], truths: PageRect[], threshold = 0.5) => {
  const pairs: Array<[number, number, number]> = [];
  predictions.forEach((p, i) => truths.forEach((t, j) => { const v = iou(p, t); if (v >= threshold) pairs.push([v, i, j]); }));
  pairs.sort((a, b) => b[0] - a[0]);
  const usedP = new Set<number>();
  const usedT = new Set<number>();
  for (const [, i, j] of pairs) if (!usedP.has(i) && !usedT.has(j)) { usedP.add(i); usedT.add(j); }
  return { tp: usedT.size, fp: predictions.length - usedP.size, fn: truths.length - usedT.size };
};
export const f1 = ({ tp, fp, fn }: { tp: number; fp: number; fn: number }) => {
  const p = tp / Math.max(1, tp + fp);
  const r = tp / Math.max(1, tp + fn);
  return { p, r, f1: p + r ? 2 * p * r / (p + r) : 0 };
};
