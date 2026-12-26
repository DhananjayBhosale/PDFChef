// What a long job does when its screen is left, and what Compress claims about the size.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '../../services/i18n/core.ts';
import * as errors from '../../services/i18n/errors.ts';
import * as format from '../../components/UI/format.ts';
import * as compressionConfig from '../../services/pdfCompressionConfig.ts';
import { later, openScreen } from './screenHarness.ts';

const pdf = () => new File([`%PDF-1.7${' '.repeat(992)}`], 'a.pdf', { type: 'application/pdf' });

const compress = async (engine: Record<string, unknown> = {}) => {
  const saved: Blob[] = [];
  const screen = openScreen('components/Tools/CompressPDF.tsx', 'CompressPDF', {
    core, errors, format,
    pdfCompressionConfig: compressionConfig,
    uuid: { v4: () => '1' },
    pdfBrowser: { analyzePDF: async () => ({ isTextHeavy: false, pageCount: 1 }), releasePDFDocument: async () => undefined, ...engine },
    parts: { useAnnouncer: () => [null, () => undefined], useToolAnnounce: () => () => undefined },
    pdfShared: { downloadBlob: (blob: Blob) => saved.push(blob) },
    workspace: { getWorkspaceSettings: () => ({ autoDownload: true }) },
    useWorkspaceRuntime: { useWorkspacePlatform: () => ({ capabilities: {} }) },
  });
  screen.open();
  screen.one('FileUpload').onFilesSelected([pdf()]);
  await screen.settle();
  return { screen, saved };
};

test('Compress shows no size estimate while it keeps the text: it cannot know it', async () => {
  let measured = 0;
  const { screen } = await compress({ measureProjectedSize: async () => { measured += 1; return 543; } });
  const side = () => screen.text(screen.one('ToolScreen').side);
  const wait = async () => { await new Promise((resolve) => setTimeout(resolve, 260)); await screen.settle(); };
  await wait();
  assert.equal(measured, 0);
  assert.doesNotMatch(side(), /543/);
  // With the text given up, there is one.
  screen.all('button').find((button) => button.props.role === 'switch')!.props.onClick();
  await screen.settle(2);
  await wait();
  assert.match(side(), /543/);
});

test('leaving Compress while it runs saves nothing', async () => {
  const work = later<{ status: string; data: Uint8Array; meta: { compressedSize: number } }>();
  const { screen, saved } = await compress({ compressPDFAdaptive: () => work.promise });
  screen.one('ToolScreen').onRun();
  await screen.settle(3);
  screen.close();
  work.resolve({ status: 'success', data: new Uint8Array(100), meta: { compressedSize: 100 } });
  await screen.settle();
  assert.deepEqual(saved, []);
});

test('leaving PDF to Image while it runs saves nothing', async () => {
  const picture = later<{ blob: Blob }>();
  const saved: string[] = [];
  const screen = openScreen('components/Tools/PDFToImage.tsx', 'PDFToImage', {
    core, errors, format,
    uuid: { v4: () => '1' },
    pdfShared: { isPdfFile: () => true, deliverBlob: async (_: Blob, name: string) => saved.push(name), revokeObjectUrls: () => undefined },
    pdfLazy: {
      loadPDFDocument: async () => ({ numPages: 1, getPage: async () => ({ getViewport: () => ({ width: 100, height: 100 }) }) }),
      extractEmbeddedImagesFromPDF: async () => [],
      renderPageAsImage: async () => ({ width: 100, height: 100, sizeBytes: 10, objectUrl: 'blob:x' }),
      renderPdfPageToBlob: () => picture.promise,
    },
    androidParity: {
      resolveOptionalPageSelection: () => [0], imageExportExtension: () => 'jpg', imageExportRenderScale: () => 1,
      DEFAULT_IMAGE_EXPORT_QUALITY: 85, DEFAULT_IMAGE_EXPORT_SCALE: 1.2, MIN_IMAGE_EXPORT_QUALITY: 40, MIN_IMAGE_EXPORT_SCALE: 1, MAX_IMAGE_EXPORT_SCALE: 3,
    },
    workspace: { shouldWarnForBytes: () => false },
    toolScreenSession: { replacedOnItsTool: () => false },
    usePanZoom: { usePanZoom: () => ({}), ZOOM_GLIDE: '' },
    parts: { useAnnouncer: () => [null, () => undefined] },
    values: 'components/Tool/values.ts',
  });
  screen.open();
  screen.one('FileUpload').onFilesSelected([pdf()]);
  await screen.settle();
  screen.one('ToolScreen').onRun();
  await screen.settle(3);
  screen.close();
  picture.resolve({ blob: new Blob(['x']) });
  await screen.settle();
  assert.deepEqual(saved, []);
});
