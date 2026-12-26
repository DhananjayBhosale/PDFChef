import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import english from '../../services/i18n/en-US.ts';
import { buildPageNumberText } from '../../services/androidParity.ts';
import { photoOutputName, photoStem } from '../../components/UI/format.ts';
import { numberList } from '../../components/Tool/values.ts';
import { getWorkspaceSettings } from '../../services/workspace.ts';

// Path to 9, part 2. Behaviour is checked in the browser by
// scripts/verify-path-to-9-part2.mjs and by
// scripts/verify-forced-colors.mjs; these pin the contracts in the source.
const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('item 1: Remove blank pages marks the pages first and drops exactly the marked ones', () => {
  const doc = read('services/pdfDocument.ts');
  assert.match(doc, /export const findBlankPages = async \(/);
  assert.match(doc, /pages\?: readonly number\[\]/);
  const tools = read('components/Tools/PdfAdvancedTools.tsx');
  assert.match(tools, /findBlankPages\(/);
  assert.match(tools, /removeBlankPagesFromPDF\(file\.file, \{ pages: marked\.map\(\(index\) => index \+ 1\) \}\)/);
  // At least one page stays: the action is off when every page is marked.
  assert.match(tools, /const allMarked = totalPages > 0 && marked\.length >= totalPages;/);
  assert.match(tools, /marked\.length === 0 \|\| allMarked/);
  assert.deepEqual(english['blankPages.marked'], { one: 'Page {v0} will be removed.', other: 'Pages {v0} will be removed.' });
  assert.equal(numberList([2, 5]), '2 and 5');
});

test('item 2: Page Numbers offers format presets and names positions in words', () => {
  const page = read('components/Tools/PageNumbersPDF.tsx');
  // The list lives beside the formatter, so Header & Footer offers the same ones (pass 5, item 5).
  assert.match(page, /const FORMAT_PRESETS = PAGE_NUMBER_FORMAT_PRESETS;/);
  assert.match(readFileSync(new URL('../../services/androidParity.ts', import.meta.url), 'utf8'), /export const PAGE_NUMBER_FORMAT_PRESETS = \['\{n\}', 'Page \{n\}', 'Page \{n\} of \{total\}', '\{n\} \/ \{total\}'\] as const;/);
  assert.deepEqual(
    ['{n}', 'Page {n}', 'Page {n} of {total}', '{n} / {total}'].map((format) => buildPageNumberText(format, 1, 3)),
    ['1', 'Page 1', 'Page 1 of 3', '1 / 3'],
  );
  for (const key of ['topLeft', 'topCenter', 'topRight', 'bottomLeft', 'bottomCenter', 'bottomRight']) {
    assert.ok(page.includes(`key: 'pageNumbers.position.${key}'`), key);
    assert.ok(english[`pageNumbers.position.${key}` as keyof typeof english], key);
  }
  assert.match(page, /const positionAt = \(x: number, y: number\) => POSITION_PRESETS\.find/);
});

test('item 5: a photos PDF is named after its first photo', () => {
  assert.equal(photoStem('IMG_2041.HEIC'), 'IMG_2041');
  assert.equal(photoOutputName('Receipt March.jpg', 'Image to PDF'), 'Receipt March.pdf');
  assert.match(photoOutputName(undefined, 'Image to PDF'), /^Image to PDF .+\.pdf$/);
  assert.match(read('components/Tools/MakePDF.tsx'), /const photosPdfName = \(\) => photoStem\(images\[0\]\?\.file\.name\) \|\| freshPdfName\(\);/);
  assert.match(read('components/Tools/ImageToPDF.tsx'), /photoOutputName\(firstImage\?\.file\.name/);
});

// Onboarding promises that results are kept; someone who never opened Settings must get that.
test('results are kept in Recent for someone who never chose', () => {
  assert.equal(getWorkspaceSettings().keepLocalHistory, true);
});
