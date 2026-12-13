import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { pdfFailureMessage } from '../../services/i18n/errors.ts';
import { assertOutputSize } from '../../services/pdfShared.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

// On Android a ZIP of extracted pictures over the 256 MB save limit said only "The pictures could
// not be put into a zip file" (Extract Images) or "Embedded image export failed" (PDF to Image):
// the save refused it for its size, and that reason was dropped.
test('a picture ZIP too big to save says so, with its size and the limit', () => {
  let refusal: unknown;
  try {
    assertOutputSize(300 * 1024 * 1024, 256 * 1024 * 1024);
  } catch (error) {
    refusal = error;
  }
  assert.ok(refusal, 'the save refuses a result over the limit');
  assert.equal(
    pdfFailureMessage(refusal, 'fallback'),
    'This result is too big to save: 300 MB. PDF Chef can save files up to 256 MB. Try fewer pages or photos, or split the PDF first.',
  );
  assert.equal(pdfFailureMessage(new Error('zip internals'), 'fallback'), 'fallback', 'other failures keep the screen\'s own words');
});

test('both picture ZIP screens show the save\'s reason instead of a vague failure', () => {
  assert.match(
    read('components/Tools/PdfAdvancedTools.tsx'),
    /error: pdfFailureMessage\(error, t\("pdf-advanced-tools\.the\.pictures\.could\.not\.be\.put\.into\.d67287"\)\)/,
  );
  // Also when the download first waited for access (a preview-only result).
  assert.match(
    read('components/Tools/PdfAdvancedTools.tsx'),
    /catch \(error\) \{\s*\/\/ [^\n]*\n\s*if \(error instanceof LocalizedError && error\.translationKey === 'error\.outputTooLarge'\) throw error;/,
  );
  assert.match(
    read('components/Tools/PDFToImage.tsx'),
    /error: pdfFailureMessage\(error, t\("pdfto-image\.embedded\.image\.export\.failed\.e49cf7"\)\)/,
  );
});
