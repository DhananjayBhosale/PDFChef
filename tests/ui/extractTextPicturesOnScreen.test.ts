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
  // A newer read, Choose another file or leaving the tool stops it and frees a late picture.
  assert.match(draw, /if \(previewDocRef\.current !== source\) \{\s*if \(preview\) revokeObjectUrl\(preview\.url\);/);
  assert.match(between('const invalidateActiveRun', 'const clearExtraction'), /previewDocRef\.current = null;/);
  // Leaving the tool stops it too: a picture made after that would reopen the released document.
  assert.match(source, /activeRunRef\.current \+= 1;\s*protectedPasswordRef\.current = null;\s*\/\/[^\n]*\n\s*previewDocRef\.current = null;\s*closeProtectedDoc\(\);/);
  // Only from the document the words came from, never reopened from the file.
  assert.match(draw, /const preview = await createPagePreview\(source\.doc, pageNumber - 1, \(\) => previewDocRef\.current !== source\);/);
  assert.doesNotMatch(draw, /loadPDFDocument\(/);
  // A page that left the screen while others were drawn is skipped.
  assert.match(draw, /if \(!drawnPagesRef\.current\.has\(pageNumber\)\) continue;/);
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
  // Once every page has its picture, it closes then, so the PDF worker can stop when idle.
  assert.match(between('const drawingPicturesRef', 'const exportText'), /if \(source\.locked && previewDocRef\.current === source && !pageResultsRef\.current\.some\(\(page\) => page\.previewPending\)\) \{\s*previewDocRef\.current = null;\s*closeProtectedDoc\(\);/);
});

test('drawing one picture does not draw every card again', () => {
  const preview = readFileSync(resolve(root, 'components/UI/SelectablePagePreview.tsx'), 'utf8');
  assert.match(preview, /export const SelectablePagePreview = React\.memo\(PagePreview\);/);
});
