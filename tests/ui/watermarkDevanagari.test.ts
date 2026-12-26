// A Hindi watermark, header and page number.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { asFile, engine, openWithPdfJs } from '../services/pdfEngineNode.ts';
import * as core from '../../services/i18n/core.ts';
import { loadDevanagariFonts } from '../../services/pdfDevanagari.ts';
import { later, openScreen } from './screenHarness.ts';

const textOf = (bytes: Uint8Array) => openWithPdfJs(bytes, async (doc) => {
  const content = await (await doc.getPage(1)).getTextContent();
  return content.items.map((item: any) => item.str).join('');
});

test('Hindi is written as real text by Watermark, Header & Footer and Page numbers', async () => {
  await loadDevanagariFonts(async (id) => new Uint8Array(readFileSync(
    new URL(`../../assets/fonts/pdf-edit/${id.replace(/(Regular|Bold)$/, '-$1')}.ttf`, import.meta.url),
  )));
  const blank = await PDFDocument.create();
  blank.addPage([595, 842]);
  const file = asFile(await blank.save());

  const watermarked = await engine.addWatermarkToPDF(file, { text: 'गोपनीय', size: 48, opacity: 0.3, rotation: 45, color: '#888888' });
  assert.match(await textOf(watermarked), /गोपनीय/);
  const headed = await engine.addHeaderFooterToPDF(file, { headerText: 'मराठी शीर्षक', footerText: '', fontSize: 12, includePageNumbers: false });
  assert.match(await textOf(headed), /मराठी शीर्षक/);
  const numbered = await engine.addPageNumbersToPDF(file, { format: 'पान {n}', fontSize: 12, xPercent: 0.5, yPercent: 0.05, startPage: 1, endPage: 1 });
  assert.match(await textOf(numbered), /पान 1/);
});

/** Watermark on a phone, with Hindi typed and its face still loading. */
const hindiWatermark = async (unshaped: string | null) => {
  const fonts = later();
  const screen = openScreen('components/Tools/WatermarkPDF.tsx', 'WatermarkPDF', {
    core,
    useMediaQuery: { useWide: () => false },
    useRemembered: { useRemembered: (name: string, initial: unknown) => [name === 'text' ? 'गोपनीय' : initial, () => undefined] },
    useLineTextCheck: 'hooks/useLineTextCheck.ts',
    pdfDevanagari: {
      loadDevanagariFonts: () => fonts.promise,
      devanagariFontsReady: () => false,
      firstUnshapedDevanagariCharacter: () => unshaped,
      measureDevanagariText: () => 100,
      devanagariCssFamily: () => 'Mukta',
    },
    androidParity: {
      sanitizeWatermarkText: (text: string) => text, watermarkLayout: () => null,
      DEFAULT_WATERMARK_SIZE: 48, DEFAULT_WATERMARK_OPACITY: 0.3, DEFAULT_WATERMARK_ROTATION_DEGREES: 45,
      DEFAULT_WATERMARK_COLOR_HEX: '#888888', DEFAULT_WATERMARK_X_PERCENT: 0.5, DEFAULT_WATERMARK_Y_PERCENT: 0.5,
      WATERMARK_MIN_SIZE: 8, WATERMARK_MAX_SIZE: 200, WATERMARK_MIN_OPACITY: 0.05, WATERMARK_MIN_ROTATION_DEGREES: -90, WATERMARK_MAX_ROTATION_DEGREES: 90,
    },
    pdfLazy: {
      loadDisposablePDFDocument: async () => ({ getPage: async () => ({}) }),
      renderPageAsImage: async () => ({ objectUrl: 'data:,' }),
      pdfFileProblem: async () => null,
    },
    pdfPreviewFont: { getPdfPreviewFont: async () => ({}), unsupportedPdfPreviewCharacter: () => null },
    pdfPageGeometry: { getPdfPreviewLayoutSize: () => ({ width: 595, height: 842 }) },
    pdfShared: { isPdfFile: () => true },
    uuid: { v4: () => '1' },
    PagePeek: { usePinchToOpen: () => ({}) },
    useNotPdfGate: { useNotPdfGate: (choose: unknown) => ({ choose }) },
  });
  screen.open();
  screen.one('FileUpload').onFilesSelected([new File(['%PDF-1.7'], 'a.pdf', { type: 'application/pdf' })]);
  await screen.settle();
  return { screen, fonts };
};

test('Watermark cannot save Hindi text before its face has loaded', async () => {
  const { screen, fonts } = await hindiWatermark(null);
  assert.equal(screen.one('ToolScreen').runDisabled, true);
  fonts.resolve();
  await screen.settle();
  assert.equal(screen.one('ToolScreen').runDisabled, false);
});

test('a phone keeps Watermark\'s error on the screen when a character cannot be written', async () => {
  const { screen, fonts } = await hindiWatermark('ॿ');
  fonts.resolve();
  await screen.settle();
  const { notice, runDisabled } = screen.one('ToolScreen');
  assert.equal(notice.props.role, 'alert');
  assert.match(screen.text(notice), /ॿ/);
  assert.equal(runDisabled, true);
});
