import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '../../services/i18n/core.ts';
import * as errors from '../../services/i18n/errors.ts';
import { LocalizedError, pdfFailureMessage } from '../../services/i18n/errors.ts';
import { assertOutputSize } from '../../services/pdfShared.ts';
import { openScreen } from './screenHarness.ts';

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

// Also when the download first waited for access (a preview-only result).
for (const grant of ['allowed', 'preview-only']) {
  test(`Extract Images says why its ZIP is too big to save (${grant} result)`, async () => {
    const screen = openScreen('components/Tools/PdfAdvancedTools.tsx', 'ExtractImagesPDF', {
      core, errors,
      uuid: { v4: () => '1' },
      pdfLazy: {
        loadDisposablePDFDocument: async () => ({ numPages: 1, destroy: async () => undefined }),
        extractEmbeddedImagesFromPDF: async () => [{ id: '1', extension: 'png', pageNumbers: [1], objectUrl: 'blob:x', blob: new Blob(['p']) }],
      },
      storedZip: { storedZip: async () => new Blob(['zip']) },
      pdfShared: { downloadBlob: () => { throw new LocalizedError('error.outputTooLarge', { v0: '300', v1: '256' }); } },
      useMonetization: { useMonetization: () => ({
        completeJob: async () => grant,
        runWithExportAccess: async (download: () => Promise<void>) => { await download(); return { status: 'allowed' }; },
      }) },
    });
    screen.open();
    screen.one('FileToolScreen').onFilesSelected([new File(['%PDF-1.7'], 'a.pdf', { type: 'application/pdf' })]);
    await screen.settle();
    screen.one('FileToolScreen').onAction();
    await screen.settle();
    assert.match(screen.one('FileToolScreen').status.error, /too big to save: 300 MB/);
  });
}
