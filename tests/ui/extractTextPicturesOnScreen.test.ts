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

// 12 Dec review, item 8: Normal PDF drew a picture of every page while it read the words, although
// only 12 cards are drawn at first. A 500-page PDF took 14 s on an iPhone and up to 26 s on a OnePlus.
test('Normal PDF reads every page\'s words but draws no page pictures while it reads', () => {
  const read = between('const extractTextLayer', 'const extractWithOCR');
  assert.doesNotMatch(read, /createPagePreview\(/);
  assert.match(read, /getPageSelectableTextLines\(pdfDoc, pageIndex, PAGE_PREVIEW_CONFIG\.scale\)/);
  assert.match(read, /previewUrl: null,[\s\S]*?previewPending: true,/);
  assert.match(read, /for \(let pageIndex = 0; pageIndex < totalPages; pageIndex \+= 1\)/, 'every page is read');
});

test('pictures are drawn only for the cards on screen, from the same document', () => {
  const draw = between('const drawingPicturesRef', 'const exportText');
  assert.match(draw, /drawnPageResults\.filter\(\(page\) => page\.previewPending\)/);
  assert.match(draw, /createPagePreview\(doc, pageNumber - 1\)/);
  // A newer read, Choose another file or leaving the tool stops it and frees a late picture.
  assert.match(draw, /if \(previewDocRef\.current !== source\) \{\s*if \(preview\) revokeObjectUrl\(preview\.url\);/);
  assert.match(between('const invalidateActiveRun', 'const clearExtraction'), /previewDocRef\.current = null;/);
  // Drawing a picture does not start the cards again from the first 12.
  assert.match(source, /useEffect\(\(\) => \{ setShownCards\(PAGE_CARD_BATCH\); \}, \[pageFilter, resultsGeneration\]\);/);
});

test('Copy all and Download use every page\'s words, drawn or not', () => {
  assert.match(between('const exportText = useMemo', '[pageResults]'), /pageResults\s*\.map\(\(page\) => \(pageHasExtractedText\(page\) \? page\.text\.trimEnd\(\) : ''\)\)/);
});

test('a password PDF stays open for its pictures until the next read or leaving, then closes', () => {
  const run = between('const runExtraction', 'const handleFilesSelected');
  assert.match(run, /previewDocRef\.current = null;\s*closeProtectedDoc\(\);/);
  assert.match(run, /if \(protectedPassword !== null && openedDoc && previewDocRef\.current\?\.doc !== openedDoc\)/);
});
