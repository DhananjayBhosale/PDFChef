import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { planSizeChunks } from '../../services/sizeChunks.ts';
import { copyPagesWithForms } from '../../services/pdfPageCopy.ts';
import { removeUnusedPdfObjects } from '../../services/pdfHiddenInfo.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** The page-by-page loop splitPDFByMaximumSize had before (ba20774), kept here as the reference. */
const pageByPage = async <T extends { byteLength: number }>(indices: number[], max: number, serialize: (chunk: number[]) => Promise<T>) => {
  const parts: Array<{ indices: number[]; bytes: T }> = [];
  let current: number[] = [];
  let currentBytes: T | null = null;
  for (const pageIndex of indices) {
    const candidate = [...current, pageIndex];
    const bytes = await serialize(candidate);
    if (bytes.byteLength <= max) {
      current = candidate;
      currentBytes = bytes;
    } else if (current.length) {
      parts.push({ indices: current, bytes: currentBytes ?? await serialize(current) });
      const single = await serialize([pageIndex]);
      if (single.byteLength > max) throw new Error(`page ${pageIndex + 1}`);
      current = [pageIndex];
      currentBytes = single;
    } else {
      throw new Error(`page ${pageIndex + 1}`);
    }
  }
  if (current.length) parts.push({ indices: current, bytes: currentBytes ?? await serialize(current) });
  return parts;
};

const outcome = async (run: () => Promise<Array<{ indices: number[] }>>) => {
  try {
    return (await run()).map((part) => part.indices);
  } catch (error) {
    return (error as Error).message;
  }
};

test('the parts are the same as the page-by-page loop made, for any page sizes', async () => {
  let seed = 7;
  const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let round = 0; round < 3000; round += 1) {
    const count = 1 + Math.floor(random() * 40);
    // A file's overhead, then each page adds its own size (and some pages share nothing).
    const sizes = Array.from({ length: count }, () => (random() < 0.05 ? 400 : 1 + Math.floor(random() * 60)));
    const overhead = 20;
    const max = overhead + Math.floor(random() * 300);
    const serialize = async (chunk: number[]) => ({ byteLength: overhead + chunk.reduce((sum, index) => sum + sizes[index], 0) });
    // Any selection of pages, in order: Split's page subset.
    const indices = Array.from({ length: count }, (_, index) => index).filter(() => random() < 0.85);
    if (!indices.length) continue;
    const expected = await outcome(() => pageByPage(indices, max, serialize));
    const actual = await outcome(() => planSizeChunks(indices, max, serialize, (pageIndex) => new Error(`page ${pageIndex + 1}`)));
    assert.deepEqual(actual, expected, `round ${round}`);
  }
});

test('real PDFs: the same parts with far fewer saves (a 300-page file under the limit: 10 saves, not 300)', async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= 300; page += 1) {
    const sheet = doc.addPage([595, 842]);
    for (let line = 0; line < 4; line += 1) sheet.drawText(`Page ${page}, item ${line + 1}: minutes of the meeting held on ${page % 28 + 1} March`, { x: 50, y: 780 - line * 16, size: 12, font });
  }
  const source = await PDFDocument.load(await doc.save());
  let saves = 0;
  // A part saved the way Split by size saves it (services/pdfDocument.ts), with fixed dates so the
  // same pages always save to the same bytes.
  const serialize = async (chunk: number[]) => {
    saves += 1;
    const part = await PDFDocument.create();
    (await copyPagesWithForms(part, source, chunk)).forEach((page) => part.addPage(page));
    removeUnusedPdfObjects(part);
    part.setCreationDate(new Date(0));
    part.setModificationDate(new Date(0));
    return part.save();
  };
  const all = Array.from({ length: 300 }, (_, index) => index);
  // Under the limit: one part, found in about 2·log2(300) saves.
  const started = Date.now();
  const whole = await planSizeChunks(all, 1024 * 1024, serialize, () => new Error('too large'));
  assert.deepEqual(whole.map((part) => part.indices.length), [300]);
  assert.ok(saves <= 12, `${saves} saves`);
  assert.ok(Date.now() - started < 20_000, `${Date.now() - started} ms`);
  // Over the limit: several parts, the same as the page-by-page loop's, page for page.
  const pages = all.slice(0, 120);
  saves = 0;
  const limit = Math.floor((await serialize(pages)).byteLength / 4);
  saves = 0;
  const fast = await planSizeChunks(pages, limit, serialize, () => new Error('too large'));
  const fastSaves = saves;
  saves = 0;
  const slow = await pageByPage(pages, limit, serialize);
  assert.ok(fast.length >= 3, `${fast.length} parts`);
  assert.deepEqual(fast.map((part) => part.indices), slow.map((part) => part.indices));
  assert.ok(fast.every((part) => part.bytes.byteLength <= limit));
  assert.ok(fastSaves < saves / 2, `${fastSaves} saves vs ${saves}`);
});

test('a page that does not fit on its own is named, as before', async () => {
  const sizes = [10, 10, 500, 10];
  const serialize = async (chunk: number[]) => ({ byteLength: chunk.reduce((sum, index) => sum + sizes[index], 0) });
  await assert.rejects(planSizeChunks([0, 1, 2, 3], 100, serialize, (pageIndex) => new Error(`page ${pageIndex + 1}`)), /page 3/);
  await assert.rejects(planSizeChunks([2, 3], 100, serialize, (pageIndex) => new Error(`page ${pageIndex + 1}`)), /page 3/);
});

test('pages of about the same weight: the aimed try lands next to the answer, so less is written', async () => {
  // The PC-SPLIT-1 file's shape: 500 photo pages, 266 MiB, parts of at most 50 MB.
  const page = Math.round((266 * 1024 * 1024) / 500);
  let saves = 0;
  let written = 0;
  const serialize = async (chunk: number[]) => {
    saves += 1;
    const byteLength = 2000 + chunk.length * page;
    written += byteLength;
    return { byteLength };
  };
  const parts = await planSizeChunks(Array.from({ length: 500 }, (_, index) => index), 50 * 1024 * 1024, serialize, () => new Error('too large'));
  assert.deepEqual(parts.map((part) => part.indices.length), [93, 93, 93, 93, 93, 35]);
  // Halving alone took 77 saves and 2,175 MB here; aiming takes 62 and 1,521 MB.
  assert.ok(saves <= 66, `${saves} saves`);
  assert.ok(written <= 1700 * 1024 * 1024, `${Math.round(written / 1024 / 1024)} MB written`);
});

test('Split by size uses the planner', () => {
  const source = readFileSync(resolve(root, 'services/pdfDocument.ts'), 'utf8');
  const split = source.slice(source.indexOf('export const splitPDFByMaximumSize'), source.indexOf('export const extractPages'));
  assert.match(split, /const parts = await planSizeChunks\(\s*indices,\s*maximumBytes,\s*serialize,/);
  assert.match(split, /pdf-document\.page\.exceeds\.the\.mb\.limit\.on\.its\.16eb2d/);
  assert.doesNotMatch(split, /candidateIndices/);
});
