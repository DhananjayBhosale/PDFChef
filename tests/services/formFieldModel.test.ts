import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  DETECTOR_DOWNLOAD_BYTES, MODEL_FILE, RUNTIME_FILE, SUGGESTION_CAP, automaticFieldName, decodeDetections, modelInput, pageTurn, rotatePixels,
  suggestionKind, unturnRect, uprightTurn, type ModelBox, type Turn,
} from '../../services/formFieldModel.ts';
import { detectFields, uniqueFieldName, type DetectionPage } from '../../services/formFieldDetection.ts';
import { MODEL_CACHE } from '../../services/formFieldModelStore.ts';
import { CORPUS, ROOT, detectionPage, f1, localModelPath, matchPage, nodeDetector, openPdf } from './formFieldNode.ts';

const logit = (p: number) => Math.log(p / (1 - p));

test('decoding keeps boxes at 0.4 or more, takes the best of the first three classes, and drops overlaps', () => {
  // Four queries (centre x, centre y, width, height); 5 classes, only the first three count.
  const dets = [0.5, 0.5, 0.2, 0.1, 0.51, 0.5, 0.2, 0.1, 0.1, 0.1, 0.05, 0.05, 0.8, 0.8, 0.1, 0.1];
  const logits = [
    logit(0.9), logit(0.1), logit(0.1), 9, 9, // text, 0.9 (classes 3 and 4 are ignored)
    logit(0.7), logit(0.2), logit(0.1), 0, 0, // overlaps the first, lower: dropped
    logit(0.1), logit(0.6), logit(0.1), 0, 0, // choice, 0.6
    logit(0.39), logit(0.1), logit(0.1), 0, 0, // under 0.4: dropped
  ];
  const boxes = decodeDetections(dets, logits, 5);
  assert.equal(boxes.length, 2);
  assert.equal(boxes[0].cls, 'text');
  assert.ok(Math.abs(boxes[0].score - 0.9) < 1e-6);
  assert.deepEqual([boxes[0].x, boxes[0].y, boxes[0].width, boxes[0].height].map((v) => +v.toFixed(4)), [0.4, 0.45, 0.2, 0.1]);
  assert.equal(boxes[1].cls, 'choice');
});

test('classes map to the editor: text, checkbox, and a signature is a text field named signature', () => {
  assert.deepEqual(suggestionKind('text'), { kind: 'text' });
  assert.deepEqual(suggestionKind('choice'), { kind: 'checkbox' });
  assert.deepEqual(suggestionKind('signature'), { kind: 'text', name: 'signature' });
});

test('the resize is stretched, antialiased and ImageNet-normalised', () => {
  // 40 x 20 picture, left half black, right half white, shrunk to 8 x 8.
  const width = 40; const height = 20; const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const v = x < 20 ? 0 : 255; const i = (y * width + x) * 4;
    pixels[i] = v; pixels[i + 1] = v; pixels[i + 2] = v; pixels[i + 3] = 255;
  }
  const out = modelInput(pixels, width, height, 8);
  assert.equal(out.length, 3 * 64);
  const red = (x: number, y: number) => out[y * 8 + x] * 0.229 + 0.485; // back to 0–1
  assert.ok(Math.abs(red(0, 0)) < 1e-6, 'black stays black');
  assert.ok(Math.abs(red(7, 7) - 1) < 1e-6, 'white stays white');
  // Columns 3 and 4 straddle the edge: blended, not a hard step (antialiased), and symmetric.
  assert.ok(red(3, 4) > 0 && red(3, 4) < 0.5 && red(4, 4) > 0.5 && red(4, 4) < 1);
  assert.ok(Math.abs(red(3, 4) + red(4, 4) - 1) < 0.01);
  // Every row is the same: the picture is stretched to the square, not padded.
  for (let y = 0; y < 8; y += 1) assert.ok(Math.abs(red(0, y)) < 1e-6 && Math.abs(red(7, y) - 1) < 1e-6);
  // The green plane uses its own mean and spread.
  assert.ok(Math.abs(out[64 + 7] * 0.224 + 0.456 - 1) < 1e-6);
});

test('turning a picture upright and a found box back are inverses for every quarter turn', () => {
  const width = 4; const height = 2; const pixels = new Uint8ClampedArray(width * height * 4);
  pixels[(0 * width + 3) * 4] = 200; // the top-right pixel
  const at = (picture: { pixels: ArrayLike<number>; width: number }, x: number, y: number) => picture.pixels[(y * picture.width + x) * 4];
  assert.equal(at(rotatePixels(pixels, width, height, 90), 1, 3), 200); // clockwise: top-right goes to bottom-right
  assert.equal(at(rotatePixels(pixels, width, height, 180), 0, 1), 200);
  assert.equal(at(rotatePixels(pixels, width, height, 270), 0, 0), 200);
  // A box at the top-right of the page, seen on each turned picture, comes back to the same place.
  const box = { x: 0.7, y: 0.05, width: 0.2, height: 0.1 };
  const seen: Record<Turn, { x: number; y: number; width: number; height: number }> = {
    0: box,
    90: { x: 1 - (box.y + box.height), y: box.x, width: box.height, height: box.width },
    180: { x: 1 - (box.x + box.width), y: 1 - (box.y + box.height), width: box.width, height: box.height },
    270: { x: box.y, y: 1 - (box.x + box.width), width: box.height, height: box.width },
  };
  for (const turn of [0, 90, 180, 270] as Turn[]) {
    const back = unturnRect(seen[turn], turn);
    for (const key of ['x', 'y', 'width', 'height'] as const) assert.ok(Math.abs(back[key] - box[key]) < 1e-9, `${turn} ${key}`);
  }
  // Text read at 90° is turned 270° clockwise to stand upright.
  assert.equal(pageTurn([{ text: 'Applicant name', readingTurn: 90 }, { text: 'x' }]), 90);
  assert.equal(uprightTurn(90), 270);
  assert.equal(uprightTurn(0), 0);
});

const blankPage = (boxes: number): DetectionPage => ({
  width: 600, height: 800, lines: [], keepClear: [],
  render: async (scale) => ({ pixels: new Uint8ClampedArray(Math.floor(600 * scale) * Math.floor(800 * scale) * 4).fill(255), width: Math.floor(600 * scale), height: Math.floor(800 * scale) }),
  ...{ boxes },
});

test('one Detect suggests at most 300 boxes over all pages, with valid unique names', async () => {
  assert.equal(SUGGESTION_CAP, 300);
  const detector = {
    detect: async (): Promise<ModelBox[]> => Array.from({ length: 120 }, (_, i) => ({ x: (i % 10) / 10, y: Math.floor(i / 10) / 12, width: 0.05, height: 0.02, cls: i === 0 ? 'signature' : 'text', score: 0.9 })),
  };
  const found = await detectFields({ pageCount: 5, page: async () => blankPage(120), detector, taken: ['signature'] });
  assert.equal(found.length, 300);
  assert.deepEqual([...new Set(found.map((s) => s.pageIndex))], [0, 1, 2]);
  assert.equal(new Set(found.map((s) => s.name.toLowerCase())).size, 300);
  assert.ok(found.every((s) => /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(s.name)));
  assert.equal(found.filter((s) => s.name.startsWith('signature')).length, 3, 'one signature a page, never the taken name');
  assert.ok(!found.some((s) => s.name === 'signature'));
});

test('field names from labels are made valid and unique', () => {
  const taken = new Set(['name']);
  assert.equal(uniqueFieldName('name', 'text_1', taken), 'name_2');
  assert.equal(uniqueFieldName('1_date_of_birth_', 'text_2', taken), 'date_of_birth');
  assert.equal(uniqueFieldName('_', 'text_3', taken), 'text_3');
});

test('an automatic field name is never one another field has', () => {
  assert.equal(automaticFieldName('text', []), 'text_1');
  assert.equal(automaticFieldName('checkbox', ['text_1']), 'checkbox_2');
  // Three fields, then the first removed: the count alone would give text_3 a second time.
  assert.equal(automaticFieldName('text', ['text_2', 'text_3']), 'text_4');
  assert.equal(automaticFieldName('text', ['Text_2']), 'text_3');
});

test('the detector cache survives service-worker updates and native shell releases', () => {
  const sw = readFileSync(resolve(ROOT, 'public/sw.js'), 'utf8');
  assert.match(sw, /name\.startsWith\('pdf-chef-shell-'\) && name !== CACHE_NAME/);
  assert.ok(!MODEL_CACHE.startsWith('pdf-chef-shell-'));
  const index = readFileSync(resolve(ROOT, 'index.tsx'), 'utf8');
  assert.match(index, /name\.indexOf\(SHELL_CACHE_PREFIX\) === 0/);
  assert.match(index, /SHELL_CACHE_PREFIX = ['"]pdf-chef-shell-['"]/);
});

test('the hosted file names carry their hash, and the prompt states the real download', () => {
  assert.ok(MODEL_FILE.path.includes(MODEL_FILE.sha256.slice(0, 8)));
  assert.ok(RUNTIME_FILE.path.includes(RUNTIME_FILE.sha256.slice(0, 8)));
  assert.equal(DETECTOR_DOWNLOAD_BYTES, MODEL_FILE.downloadBytes + RUNTIME_FILE.downloadBytes);
  const config = readFileSync(resolve(ROOT, 'vite.config.ts'), 'utf8');
  assert.match(config, /keepOrtWasmOut/, 'the 15 MB WebAssembly stays out of dist/');
});

// The real detector on three corpus pages (born-digital, rotated 90°, scanned), scored against the
// research ground truth. Skipped when the model (output/models/) or the corpus is not on this machine.
const modelPath = localModelPath();
const corpusReady = existsSync(resolve(CORPUS, 'gt.json'));
test('the real detector finds the fields of three corpus pages', { skip: !modelPath || !corpusReady ? 'model or corpus not on this machine' : false, timeout: 300_000 }, async () => {
  const gt = JSON.parse(readFileSync(resolve(CORPUS, 'gt.json'), 'utf8'));
  const detector = await nodeDetector(modelPath!, 1);
  const totals = { tp: 0, fp: 0, fn: 0 };
  for (const [id, pageIndex] of [['irs-w9', 0], ['au-homeaffairs-47a-rot90', 2], ['irs-w9-scan', 0]] as const) {
    const pdf = await openPdf(resolve(CORPUS, `flat/${id}.pdf`));
    const found = await detectFields({ pageCount: 1, page: () => detectionPage(pdf, pageIndex), detector });
    const counts = matchPage(found, gt[id][pageIndex].boxes);
    const score = f1(counts);
    assert.ok(score.f1 > 0.7, `${id} page ${pageIndex + 1}: F1 ${score.f1.toFixed(3)}`);
    totals.tp += counts.tp; totals.fp += counts.fp; totals.fn += counts.fn;
    await pdf.loadingTask?.destroy?.();
  }
  assert.ok(f1(totals).f1 > 0.8, `three pages: F1 ${f1(totals).f1.toFixed(3)}`);
});
