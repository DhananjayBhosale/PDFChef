import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const source = readFileSync(resolve(root, 'components/Tools/OCRPDF.tsx'), 'utf8');
const between = (start: string, end: string) => {
  const from = source.indexOf(start);
  assert.ok(from > -1, `missing ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.ok(to > from, `missing ${end} after ${start}`);
  return source.slice(from, to);
};

// 12 Dec review, item 8: a 500-page PDF took 14 s on an iPhone and up to 26 s on a OnePlus.
test('a long PDF\'s words do not wait for a picture of every page', () => {
  assert.doesNotMatch(between('const extractTextLayer', 'const extractWithOCR'), /createPagePreview\(/);
});

// Speed on a long file: no running check counts which pictures are drawn.
test('page pictures are drawn only for the cards a person can see', () => {
  const draw = between('const drawingPicturesRef', 'const exportText');
  assert.match(draw, /drawnPageResults\.filter\(\(page\) => page\.previewPending\)/);
  assert.match(draw, /if \(!drawnPagesRef\.current\.has\(pageNumber\)\) continue;/);
});

// Lost words are wrong output.
test('Copy all and Download do not leave out pages that were never scrolled to', () => {
  assert.match(between('const exportText = useMemo', '[pageResults]'), /pageResults\s*\.map\(\(page\) => \(pageHasExtractedText\(page\) \? page\.text\.trimEnd\(\) : ''\)\)/);
});

// Closing it early leaves blank cards; no browser check looks at a locked file's pictures.
test('the cards of a password PDF are not left blank because the file closed early', () => {
  assert.match(between('const runExtraction', 'const handleFilesSelected'), /previewDocRef\.current\?\.doc !== openedDoc/);
});
