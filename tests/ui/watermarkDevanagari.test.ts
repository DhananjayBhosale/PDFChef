import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// A Hindi watermark.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

test('a Hindi watermark is drawn with Edit PDF\'s Devanagari writer, and a phone keeps its error on screen (mobile-01, mobile-02)', () => {
  const service = read('services/pdfDocument.ts');
  // The font name lives beside the Devanagari writer, so Watermark's screen can read it without pdf-lib.
  // Defined with the other watermark settings, so Batch can name it without loading pdf-lib (review N-3).
  assert.match(read('services/androidParity.ts'), /export const WATERMARK_DEVANAGARI_FONT: DevanagariFontId = 'MuktaBold';/);
  assert.match(read('services/pdfDevanagari.ts'), /export \{ WATERMARK_DEVANAGARI_FONT \} from '\.\/androidParity\.ts';/);
  // Watermark, Header & footer and Page numbers share one line writer; its behaviour is tested in
  // tests/services/pdfLineText.test.ts.
  const watermark = service.slice(service.indexOf('export const addWatermarkToPDF'), service.indexOf('export interface PageNumberOptions'));
  assert.match(watermark, /createLineTextFont\(pdfDoc, \[sanitizeWatermarkText\(options\.text\)\],\s*StandardFonts\.HelveticaBold, WATERMARK_DEVANAGARI_FONT,/);
  assert.match(watermark, /textFont\.finish\(\);/);
  for (const tool of ['export const addHeaderFooterToPDF', 'export const addPageNumbersToPDF']) {
    const body = service.slice(service.indexOf(tool), service.indexOf('return pdfDoc.save();', service.indexOf(tool)));
    assert.match(body, /createLineTextFont\(pdfDoc,/, `${tool} must write Devanagari`);
    assert.doesNotMatch(body, /widthOfTextAtSize|page\.drawText/, `${tool} must not reach the standard font directly`);
  }
  const lineText = read('services/pdfLineText.ts');
  assert.match(lineText, /new DevanagariPdfWriter\(pdfDoc\)/);
  assert.match(lineText, /writer!\.drawLine\(page,/);
  assert.match(lineText, /writer\?\.finish\(\)/);
  const screen = read('components/Tools/WatermarkPDF.tsx');
  assert.match(screen, /const canSave = [^;]*!textPending;/);
  assert.match(screen, /notice=\{!wide && textValidationMessage \? <Notice tone="error" id="watermark-text-error" role="alert">/);
});
