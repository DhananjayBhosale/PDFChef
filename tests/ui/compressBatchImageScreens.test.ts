// The compress, batch and image tools, pressed as a person would (code audit, 25 Dec 2026:
// findings 25 to 31). The PDF and picture engines are stand-ins; the screens are the real ones.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '../../services/i18n/core.ts';
import * as errors from '../../services/i18n/errors.ts';
import * as compressionConfig from '../../services/pdfCompressionConfig.ts';
import * as imageIntake from '../../services/imageIntake.ts';
import * as mapWithConcurrency from '../../services/mapWithConcurrency.ts';
import english from '../../services/i18n/en-US.ts';
import { later, openScreen } from './screenHarness.ts';

const pdf = (name: string, size = 1000) => new File([`%PDF-1.7${' '.repeat(size - 8)}`], name, { type: 'application/pdf' });
const picture = (name: string) => new File(['p'], name, { type: 'image/png' });
const shared = { core, errors, pdfCompressionConfig: compressionConfig, imageIntake, mapWithConcurrency };
const format = {
  sanitizeFilenameStem: (name: string) => name, splitFilename: (name: string) => ({ stem: name.replace(/\.\w+$/, '') }),
  formatBytes: (size: number) => `${size} B`, keptPdfName: (name: string) => name,
  toolOutputName: (tool: string, name: string) => `${tool}-${name}`, datedOutputName: () => 'batch.zip',
};
class Zip { file() {} async generateAsync() { return new Blob(['zip']); } }
const uuid = () => { let next = 0; return { v4: () => String(next += 1) }; };

// ------------------------------------------------------------------ Compress PDF

const compress = (options: { shrinkTo?: (dpi: number) => number; textHeavy?: (file: File) => boolean | Promise<boolean>; measure?: (file: File) => Promise<number> } = {}) => {
  const saved: { size: number }[] = [];
  const released: string[] = [];
  const configs: { projectedDPI: number }[] = [];
  const flattened: boolean[] = [];
  const engine = {
    analyzePDF: async (file: File) => ({ isTextHeavy: await (options.textHeavy?.(file) ?? false), pageCount: 1 }),
    measureProjectedSize: options.measure ?? (async () => 500),
    releasePDFDocument: async (file: File) => { released.push(file.name); },
    compressPDFAdaptive: async (_file: File, _level: string, _progress: unknown, config: { projectedDPI: number }, flatten: boolean) => {
      configs.push(config);
      flattened.push(flatten);
      const size = options.shrinkTo?.(config.projectedDPI) ?? 970;
      return { status: 'success', data: new Uint8Array(size), meta: { compressedSize: size } };
    },
  };
  const screen = openScreen('components/Tools/CompressPDF.tsx', 'CompressPDF', {
    ...shared, format, uuid: uuid(), pdfBrowser: engine,
    parts: { useAnnouncer: () => [null, () => undefined], useToolAnnounce: () => () => undefined, Notice: function Notice() {}, ProgressLine: function ProgressLine() {} },
    pdfShared: { downloadBlob: (blob: Blob) => saved.push(blob) },
    workspace: { getWorkspaceSettings: () => ({ autoDownload: true }) },
    useWorkspaceRuntime: { useWorkspacePlatform: () => ({ capabilities: {} }) },
  });
  screen.open();
  const saveAnyway = () => screen.all('button').find((button) => screen.text(button).includes(english['compress-pdf.saveAnyway']));
  const choose = async (...files: File[]) => { screen.one('FileUpload').onFilesSelected(files); await screen.settle(); };
  const run = async () => { screen.one('ToolScreen').onRun(); await screen.settle(); };
  return { screen, saved, released, configs, flattened, saveAnyway, choose, run };
};

test('25: "Save anyway" goes when the quality or the text choice changes', async () => {
  const { screen, choose, run, saveAnyway } = compress();
  await choose(pdf('a.pdf'));
  await run();
  assert.ok(saveAnyway(), 'a 3% smaller copy is offered');
  screen.one('ChefSlider').onChange(80);
  await screen.settle(2);
  assert.equal(saveAnyway(), undefined, 'the copy of the old quality is gone');
  await run();
  assert.ok(saveAnyway());
  screen.all('button').find((button) => button.props.role === 'switch')!.props.onClick();
  await screen.settle(2);
  assert.equal(saveAnyway(), undefined, 'the copy of the old text choice is gone');
});

// Release QA REG-20: every page became a picture by default, so text could no longer be searched or copied.
test('Compress PDF keeps text selectable unless the person turns it off, also for the next file', async () => {
  const { screen, choose, run, flattened } = compress();
  await choose(pdf('a.pdf'));
  await run();
  screen.all('button').find((button) => button.props.role === 'switch')!.props.onClick();
  await screen.settle(2);
  await run();
  screen.one('ChangeFile').onClick();
  await screen.settle();
  await choose(pdf('b.pdf'));
  await run();
  assert.deepEqual(flattened, [false, true, true]);
});

test('25, 27: the preview starts on the screen\'s quality, and the screen takes the one chosen in it', async () => {
  // One text-heavy file among others changes the scale for all: the preview must use the same one.
  const { screen, choose, configs } = compress({ shrinkTo: () => 500, textHeavy: (file) => file.name === 'b.pdf' });
  await choose(pdf('a.pdf'), pdf('b.pdf'));
  screen.all('button').find((button) => screen.text(button).includes('Preview'))!.props.onClick();
  await screen.settle(2);
  const preview = screen.one('ReadabilityPreview');
  assert.equal(preview.quality, 32);
  assert.equal(preview.isTextHeavy, true);
  preview.onConfirm(70);
  await screen.settle();
  assert.equal(screen.one('ChefSlider').value, 70);
  assert.deepEqual(configs.map((config) => config.projectedDPI), Array(2).fill(compressionConfig.getInterpolatedConfig(70, true).projectedDPI));
});

test('26: a file that is removed, or cleared, is closed at once', async () => {
  const { screen, choose, released } = compress();
  await choose(pdf('a.pdf'), pdf('b.pdf'), pdf('c.pdf'));
  screen.all('button').find((button) => String(button.props['aria-label']).includes('b.pdf'))!.props.onClick();
  await screen.settle(3);
  assert.deepEqual(released, ['b.pdf']);
  screen.one('ChangeFile').onClick();
  await screen.settle(3);
  assert.deepEqual(released, ['b.pdf', 'a.pdf', 'c.pdf']);
  screen.close();
  assert.equal(released.length, 3);
});

test('the size estimate of the last file is not shown for the next one', async () => {
  const old = later<number>();
  const opening = later<boolean>();
  const { screen, choose } = compress({
    measure: (file) => (file.name === 'old.pdf' ? old.promise : Promise.resolve(222)),
    textHeavy: (file) => (file.name === 'new.pdf' ? opening.promise : false),
  });
  await choose(pdf('old.pdf'));
  screen.all('button').find((button) => button.props.role === 'switch')!.props.onClick();
  await screen.settle(2);
  await new Promise((resolve) => setTimeout(resolve, 260)); // the estimate waits 220 ms for the slider to rest
  screen.one('ChangeFile').onClick();
  await screen.settle(2);
  await choose(pdf('new.pdf'));
  old.resolve(777);
  await screen.settle();
  const side = () => screen.text(screen.one('ToolScreen').side);
  assert.doesNotMatch(side(), /777/);
  opening.resolve(false);
  await screen.settle();
  await new Promise((resolve) => setTimeout(resolve, 260));
  await screen.settle();
  assert.match(side(), /222/);
});

// ------------------------------------------------------------------ the preview of the quality

const openPreview = async (generatePreviewPair: (file: File, config: { projectedDPI: number }) => Promise<unknown>) => {
  const calls: { name: string; dpi: number }[] = [];
  const screen = openScreen('components/Tools/ReadabilityPreview.tsx', 'ReadabilityPreview', {
    ...shared,
    format,
    pdfBrowser: {
      ...compressionConfig,
      generatePreviewPair: (file: File, config: { projectedDPI: number }) => {
        calls.push({ name: file.name, dpi: config.projectedDPI });
        return generatePreviewPair(file, config);
      },
    },
  });
  const files = [pdf('a.pdf'), pdf('b.pdf')].map((file) => ({ file, name: file.name }));
  const confirmed: number[] = [];
  screen.open({ file: files[0].file, files, quality: 32, config: compressionConfig.getInterpolatedConfig(32, false), isTextHeavy: false, onClose() {}, onConfirm: (quality: number) => confirmed.push(quality) });
  await screen.settle(4);
  const next = async () => {
    screen.all('button').find((button) => button.props['aria-label'] === english['readability-preview.next.file.96a748'])!.props.onClick();
    await screen.settle(4);
  };
  return { screen, calls, confirmed, next };
};
const pair = { original: 'data:a', compressed: 'data:b', pageCount: 1, pageIndex: 0, metrics: { estimatedTotalSize: 0 } };

test('27: the preview keeps the chosen quality, from the screen and from file to file', async () => {
  const { screen, calls, confirmed, next } = await openPreview(async () => pair);
  assert.equal(screen.one('ChefSlider').value, 32);
  screen.one('ChefSlider').onChange(90);
  await next(); // before the slider's short wait is over: the old file must not come back
  await new Promise((resolve) => setTimeout(resolve, 220));
  await screen.settle(4);
  assert.equal(screen.one('ChefSlider').value, 90);
  assert.deepEqual(calls.at(-1), { name: 'b.pdf', dpi: compressionConfig.getInterpolatedConfig(90, false).projectedDPI });
  screen.all('button').at(-1)!.props.onClick();
  assert.deepEqual(confirmed, [90]);
});

test('27: a page that cannot be shown says why, and the last picture goes', async () => {
  const { screen, next } = await openPreview(async (file) => {
    if (file.name === 'b.pdf') throw Object.assign(new Error('No password given'), { name: 'PasswordException' });
    return pair;
  });
  assert.equal(screen.all('ErrorText').length, 0);
  assert.equal(screen.all('img').length, 2);
  await next();
  assert.equal(screen.one('ErrorText').text, english['error.pdfLocked']);
  assert.equal(screen.all('img').length, 0);
});

// ------------------------------------------------------------------ Batch

const batch = async (options: { zip?: () => Promise<unknown>; font?: () => Promise<unknown>; compress?: (file: File) => Promise<number> } = {}) => {
  const saved: string[] = [];
  const zipped: [string, number][] = [];
  const flattened: boolean[] = [];
  class RecordingZip extends Zip { file(name?: string, blob?: Blob) { zipped.push([name!, blob!.size]); } }
  const screen = openScreen('components/Tools/BatchPDF.tsx', 'BatchPDF', {
    ...shared, format: { ...format, keptPdfName: (name: string) => `kept-${name}` },
    pdfToolResults: { reserveArchiveName: (name: string) => name },
    pdfLazy: {
      loadJSZip: options.zip ?? (async () => RecordingZip),
      analyzePDF: async () => ({ isTextHeavy: false }),
      compressPDFAdaptive: async (file: File, _level: string, _progress: unknown, _config: unknown, flatten: boolean) => {
        flattened.push(flatten);
        return { status: 'success', data: new Uint8Array(await (options.compress?.(file) ?? 500)) };
      },
      protectPDF: async () => new Uint8Array(4), addWatermarkToPDF: async () => new Uint8Array(4),
      releasePDFDocument: async () => undefined, pdfFileProblem: async () => null, needsOpenPassword: async () => true,
    },
    pdfPreviewFont: { getPdfPreviewFont: options.font ?? (async () => ({})) },
    useLineTextCheck: { useLineTextCheck: () => ({ pending: false, message: null }) },
    androidParity: { sanitizeWatermarkText: (text: string) => text },
    pdfShared: { downloadBlob: (_: Blob, name: string) => saved.push(name) },
    useDragReorder: { useDragReorder: () => ({ dragHandlers: {}, holdHandlers: {} }) },
    useCanvasScroller: { useCanvasScroller: () => ({}) },
    useWorkspaceRuntime: { useHaptics: () => () => undefined },
    LiftedCopy: { LIFT: {} },
  });
  screen.open();
  screen.one('FileUpload').onFilesSelected([pdf('a.pdf'), pdf('b.pdf')]);
  await screen.settle(3);
  const operation = async (value: string) => { screen.all('select')[0].props.onChange({ target: { value } }); await screen.settle(3); };
  const tool = () => screen.one('ToolScreen');
  return { screen, saved, zipped, flattened, operation, tool, notice: () => screen.text(tool().notice) };
};

test('batch: a watermark font that fails to load is said, and Run stays on', async () => {
  let works = false;
  const { screen, tool, operation, notice, saved } = await batch({ font: async () => { if (!works) throw new Error('offline'); return {}; } });
  await operation('watermark');
  assert.equal(notice(), english['office-document.the.font.needed.for.the.pdf.could.10b58d']);
  assert.equal(tool().runDisabled, false);
  tool().onRun();
  await screen.settle(30);
  assert.equal(notice(), english['office-document.the.font.needed.for.the.pdf.could.10b58d'], 'a run without it names the font, not the files');
  assert.deepEqual(saved, []);
  assert.equal(tool().runDisabled, false);
  works = true;
  tool().onRun();
  await screen.settle(30);
  assert.deepEqual(saved, ['batch.zip']);
  assert.notEqual(notice(), english['office-document.the.font.needed.for.the.pdf.could.10b58d']);
});

test('batch: a ZIP library that fails to load ends the run with a message', async () => {
  const { screen, tool, notice } = await batch({ zip: async () => { throw new Error('offline'); } });
  const run = tool().onRun;
  const unhandled = (reason: unknown) => { void reason; };
  process.once('unhandledRejection', unhandled);
  run();
  await screen.settle();
  process.off('unhandledRejection', unhandled);
  assert.equal(tool().progress, undefined);
  assert.equal(notice(), english['batch-pdf.unable.to.create.the.batch.zip.review.146ef1']);
});

test('batch: the password goes once the batch is done', async () => {
  const { screen, tool, operation, saved } = await batch();
  await operation('protect');
  const field = () => screen.all('input').find((input) => input.props.type === 'password')!.props;
  field().onChange({ target: { value: 'secret12' } });
  await screen.settle(2);
  assert.equal(field().value, 'secret12');
  tool().onRun();
  await screen.settle(30);
  assert.deepEqual(saved, ['batch.zip']);
  assert.equal(field().value, '');
});

test('batch: a canceled batch saves no ZIP', async () => {
  const second = later<number>();
  const canceled = await batch({ compress: async (file) => (file.name === 'b.pdf' ? second.promise : 500) });
  canceled.tool().onRun();
  await canceled.screen.settle(20);
  canceled.screen.one('ProgressLine').cancel.props.onClick();
  second.resolve(500);
  await canceled.screen.settle(20);
  assert.deepEqual(canceled.saved, []);
});

// Cycle-2 QA: Batch turned a 2.8 kB PDF into 337 kB. A copy under 5% smaller is not worth keeping.
test('batch compress keeps the original file when the copy is not smaller, and keeps text selectable', async () => {
  const { screen, tool, zipped, flattened } = await batch({ compress: async (file) => (file.name === 'b.pdf' ? 970 : 500) });
  tool().onRun();
  await screen.settle(30);
  assert.deepEqual(zipped, [['compress-a.pdf', 500], ['kept-b.pdf', 1000]]);
  assert.deepEqual(flattened, [false, false]);
});

// ------------------------------------------------------------------ Image to PDF

test('28: "Add image" on a page keeps to the image limit and the picture filter', async () => {
  const preparing = later();
  let hold = false;
  const screen = openScreen('components/Tools/ImageToPDF.tsx', 'ImageToPDF', {
    ...shared, format, uuid: uuid(),
    imageBrowser: {
      preparePdfImageAsset: async (file: File) => { if (hold) await preparing.promise; return { file, previewUrl: file.name, aspectRatio: 1 }; },
      getContainedImageSize: () => ({ width: 0.4, height: 0.4 }),
    },
    useZoom: { useZoom: () => ({ zoom: 1 }), MAX_ZOOM: 4 },
    usePdfPinchZoom: { usePdfPinchZoom: () => ({}) },
    useDragReorder: { useDragReorder: () => ({ dragHandlers: {}, overlayStyle: {}, registerItem() {} }) },
    Popover: { usePop: () => ({}), openerProps: () => ({}) },
    parts: { useToolAnnounce: () => () => undefined, ResultSlot: function ResultSlot() {} },
    'react-dom': { createPortal: () => null },
    pdfShared: { revokeObjectUrls: () => undefined },
  });
  const pages = () => screen.all('CanvasPage').map((node) => node.props.page.elements.length);
  const status = () => screen.one('StatusToast').status;
  const addToPage = () => screen.all('input').find((input) => input.props['aria-label'] === english['image-to-pdf.add.an.image.to.this.page.20871a'])!.props;
  const pick = (files: File[]) => { void addToPage().onChange({ target: { files } }); };
  screen.open();
  void screen.one('FileUpload').onFilesSelected(Array.from({ length: 97 }, (_, index) => picture(`${index}.png`)));
  await screen.settle(120);
  assert.equal(pages().length, 97);

  pick([new File(['x'], 'notes.txt', { type: 'text/plain' })]);
  await screen.settle();
  assert.equal(status().error, english['image-to-pdf.that.file.is.not.a.picture.choose.a.f92482']);
  assert.equal(pages()[0], 1);

  // Two picks at once share the three places left.
  hold = true;
  pick([picture('a.png'), picture('b.png')]);
  await screen.settle(2);
  pick([picture('c.png'), picture('d.png')]);
  preparing.resolve();
  await screen.settle();
  assert.equal(pages()[0], 4);
  assert.match(status().message, /100-image limit/);

  pick([picture('e.png')]);
  await screen.settle();
  assert.equal(pages()[0], 4);
  assert.match(status().error, /100/);
});

// ------------------------------------------------------------------ PDF to Image

test('29: a good PDF clears the last one\'s error, and starts with all its pages', async () => {
  const screen = openScreen('components/Tools/PDFToImage.tsx', 'PDFToImage', {
    ...shared, format, uuid: uuid(),
    pdfLazy: {
      loadPDFDocument: async (file: File) => { if (file.name === 'bad.pdf') throw new Error('Invalid PDF structure'); return { numPages: 5 }; },
      extractEmbeddedImagesFromPDF: async () => [],
    },
    parts: { useAnnouncer: () => [null, () => undefined], Notice: function Notice() {} },
    usePanZoom: { usePanZoom: () => ({}) },
    values: { pagesPhrase: () => ({ text: '' }), clip: () => '', percent: String, times: String },
    pdfShared: { revokeObjectUrls: () => undefined, isPdfFile: () => true },
    androidParity: { imageExportExtension: () => 'jpg', resolveOptionalPageSelection: (pages: number[], total: number) => (pages.length ? pages.map((page) => page - 1) : [...Array(total).keys()]) },
    workspace: { shouldWarnForBytes: () => false },
    pageRange: { parseBoundedPageRange: () => [1] },
  });
  screen.open();
  screen.one('FileUpload').onFilesSelected([pdf('bad.pdf')]);
  await screen.settle();
  assert.ok(screen.one('StatusToast').status.error);
  screen.one('FileUpload').onFilesSelected([pdf('good.pdf')]);
  await screen.settle();
  assert.equal(screen.one('StatusToast').status.error, undefined);

  const range = () => screen.all('input').find((input) => typeof input.props.value === 'string')!.props;
  range().onChange({ target: { value: '2' } });
  await screen.settle(2);
  assert.equal(range().value, '2');
  screen.one('ChangeFile').onClick();
  await screen.settle(2);
  screen.one('FileUpload').onFilesSelected([pdf('next.pdf')]);
  await screen.settle();
  assert.equal(range().value, '');
});

// ------------------------------------------------------------------ Convert image

test('30: a picture dropped while pictures convert joins them; one too many is refused in words', async () => {
  const steps = new Map<string, ReturnType<typeof later>>();
  const zipped: string[][] = [];
  let dropFiles: (files: File[]) => void = () => undefined;
  let unsaved = false;
  const screen = openScreen('components/Tools/ConvertImage.tsx', 'ConvertImage', {
    ...shared, format, uuid: uuid(),
    imageConvert: { DEFAULT_IMAGE_QUALITY: 85, IMAGE_FORMATS: ['image/jpeg'], IMAGE_FORMAT_LABEL: {}, IMAGE_SIZES: ['original'], isLossy: () => true, convertedName: (name: string) => name },
    imageConvertBrowser: {
      canEncodeImage: () => true,
      ImageEncodeError: class extends Error {},
      convertImage: async (file: File) => { const step = later(); steps.set(file.name, step); await step.promise; return { blob: new Blob(['ok']), width: 1, height: 1, kept: false }; },
    },
    parts: { useToolAnnounce: () => () => undefined, Notice: function Notice() {}, ProgressLine: function ProgressLine() {} },
    useFileDrop: { useFileDrop: ({ onFiles }: { onFiles: (files: File[]) => void }) => { dropFiles = onFiles; } },
    useConfirmDiscard: { useConfirmDiscard: (holds: boolean) => { unsaved = holds; return null; } },
    storedZip: { storedZip: async (outputs: { name: string }[]) => { zipped.push(outputs.map((item) => item.name)); return new Blob(['zip']); } },
    pdfShared: { downloadBlob: () => undefined },
  });
  const tool = () => screen.one('ToolScreen');
  screen.open();
  screen.one('FileUpload').onFilesSelected([picture('a.png'), picture('b.png')]);
  await screen.settle(2);
  assert.equal(unsaved, true);
  tool().onRun();
  await screen.settle(2);
  dropFiles([picture('c.png')]);
  await screen.settle(2);
  assert.equal(tool().runDisabled, true, 'the conversion still runs, and says so');
  assert.ok(tool().progress);
  dropFiles(Array.from({ length: 98 }, (_, index) => picture(`more${index}.png`)));
  await screen.settle(2);
  assert.match(screen.text(tool().notice), /Added 97 images\. The 100-image limit has been reached\./);
  for (let left = 0; left < 100; left += 1) { [...steps.values()].at(-1)!.resolve(undefined); await screen.settle(3); }
  assert.equal(zipped.length, 1);
  assert.equal(zipped[0].length, 100);
  assert.deepEqual(zipped[0].slice(0, 4), ['a.png', 'b.png', 'c.png', 'more0.png']);
  assert.equal(screen.all('li').length, 100);
  assert.equal(unsaved, false);
  assert.match(screen.text(tool().notice), /100-image limit/, 'the reason stays after the run');
});

// ------------------------------------------------------------------ the Office converters

test('31: a file with nothing to convert is refused by its kind, in every language', async () => {
  const cases = [
    ['WordToPDF', 'a.docx', 'office-document.there.is.no.readable.text.in.this.65b5c1', 'office-document.the.font.needed.for.the.pdf.could.10b58d'],
    ['PowerPointToPDF', 'a.pptx', 'office-document.this.presentation.does.not.contain.any.slides.53aa4d', 'office-document.a.slide.could.not.be.turned.the.d9c142'],
    ['ExcelToPDF', 'a.csv', 'excel-to-pdf.empty', 'excel-to-pdf.tooLarge'],
  ] as const;
  await core.setLocalePreference('de-DE', false);
  try {
    for (const [tool, name, refusal, passing] of cases) {
      for (const [key, refused] of [[refusal, true], [passing, false]] as const) {
        const fail = async () => { throw new errors.LocalizedError(key); };
        const screen = openScreen(`components/Tools/${tool}.tsx`, tool, {
          ...shared, useConverterRun: 'components/Tool/useConverterRun.ts',
          errors: { ...errors, fileHasZipHeader: async () => true },
          pdfLazy: { convertDocxToPdf: fail }, officeDocument: { convertPptxToPdf: fail },
          spreadsheet: { readSpreadsheet: fail }, spreadsheetPdf: { workbookToPdf: fail },
        });
        screen.open();
        screen.one('ConverterScreen').onSelect([new File(['PK'], name)]);
        await screen.settle(3);
        screen.one('ConverterScreen').onConvert();
        await screen.settle();
        assert.equal(screen.one('ConverterScreen').status.error, (core.t as (key: core.TranslationKey) => string)(key), `${tool}: the message is translated`);
        assert.equal(screen.one('ConverterScreen').refused, refused, `${tool}: ${key}`);
        // Read, beside Save PDF, meets the same file.
        screen.one('ConverterScreen').onChooseAnother();
        await screen.settle(2);
        screen.one('ConverterScreen').onSelect([new File(['PK'], name)]);
        await screen.settle(3);
        const error = new errors.LocalizedError(key);
        screen.one('OfficeReadButton').onError(errors.localizeError(error), error);
        await screen.settle(2);
        assert.equal(screen.one('ConverterScreen').refused, refused, `${tool}, Read: ${key}`);
      }
    }
  } finally {
    await core.setLocalePreference('en-US', false);
  }
});

test('the converters share one run: a cancelled run saves nothing, a PDF without words is refused by its title', async () => {
  const slow = later<Uint8Array>();
  let report: (current: number, total: number) => void = () => undefined;
  const saved: string[] = [];
  let convertToWord: () => Promise<Blob> = async () => new Blob(['docx']);
  const open = (tool: string) => {
    const screen = openScreen(`components/Tools/${tool}.tsx`, tool, {
      ...shared, useConverterRun: 'components/Tool/useConverterRun.ts',
      errors: { ...errors, fileHasZipHeader: async (file: File) => file.size > 2, fileHasPdfHeader: async (file: File) => file.size > 2 },
      docxConstants: { isNoWordsRefusal: (error: unknown) => errors.isKnownError(error, ['pdfto-word.noWords']) },
      pdfLazy: { convertDocxToPdf: (_: File, step: typeof report) => { report = step; return slow.promise; }, convertPDFToLayoutDocx: () => convertToWord() },
      pdfShared: { isPdfFile: () => true, downloadBytes: (_: unknown, name: string) => saved.push(name), downloadBlob: (_: unknown, name: string) => saved.push(name) },
    });
    screen.open();
    return screen;
  };
  const word = open('WordToPDF');
  const screen = () => word.one('ConverterScreen');
  screen().onSelect([new File(['x'], 'renamed.docx')]);
  await word.settle(3);
  assert.equal(screen().file, null, 'a file that only has the right name stays out');
  assert.ok(screen().status.error);
  screen().onSelect([new File(['PK..'], 'letter.docx')]);
  await word.settle(3);
  screen().onConvert();
  await word.settle(3);
  report(1, 2);
  await word.settle(1);
  assert.equal(screen().status.progress, 53);
  screen().onCancel();
  assert.throws(() => report(2, 2), { name: 'AbortError' }, 'the converter is told to stop');
  slow.resolve(new Uint8Array(1));
  await word.settle(3);
  assert.deepEqual(saved, []);
  assert.equal(screen().status.message, english['word-to-pdf.conversion.cancelled.nothing.was.saved.44e2e7']);

  const back = open('PDFToWord');
  back.one('ConverterScreen').onSelect([new File(['%PDF'], 'scan.pdf')]);
  await back.settle(3);
  back.one('ConverterScreen').onConvert();
  await back.settle(3);
  assert.deepEqual(saved, ['scan.docx']);
  convertToWord = async () => { throw new errors.LocalizedError('pdfto-word.noWords'); };
  back.one('ConverterScreen').onConvert();
  await back.settle(3);
  assert.equal(back.one('ConverterScreen').errorTitle, english['pdfto-word.there.are.no.words.to.convert.689a27']);
});

test('a converter forgets what was replaced, cancelled or left behind', async () => {
  const checks = new Map<string, ReturnType<typeof later<boolean>>>();
  const runs: ReturnType<typeof later<Uint8Array>>[] = [];
  const reading = later<object>();
  const saved: string[] = [];
  let drawn = 0;
  const open = (tool: string) => {
    const screen = openScreen(`components/Tools/${tool}.tsx`, tool, {
      ...shared, useConverterRun: 'components/Tool/useConverterRun.ts',
      errors: {
        ...errors, fileHasPdfHeader: async () => false,
        fileHasZipHeader: (file: File) => { checks.set(file.name, later<boolean>()); return checks.get(file.name)!.promise; },
      },
      pdfLazy: { convertDocxToPdf: () => { runs.push(later<Uint8Array>()); return runs.at(-1)!.promise; } },
      spreadsheet: { readSpreadsheet: () => reading.promise },
      spreadsheetPdf: { workbookToPdf: async () => { drawn += 1; return new Uint8Array(1); } },
      pdfShared: { isPdfFile: () => true, downloadBytes: (_: unknown, name: string) => saved.push(name) },
    });
    screen.open();
    return { screen, now: () => screen.one('ConverterScreen') };
  };

  // The file chosen last is the one that opens, also when the first one's check ends later.
  const word = open('WordToPDF');
  word.now().onSelect([new File(['PK'], 'first.docx')]);
  word.now().onSelect([new File(['PK'], 'second.docx')]);
  checks.get('second.docx')!.resolve(true);
  await word.screen.settle(3);
  checks.get('first.docx')!.resolve(true);
  await word.screen.settle(3);
  assert.equal(word.now().file.name, 'second.docx');

  // A cancelled run that fails later says nothing over the run that follows it.
  word.now().onConvert();
  await word.screen.settle(3);
  word.now().onCancel();
  word.now().onConvert();
  await word.screen.settle(3);
  runs[0].reject(new Error('late'));
  await word.screen.settle(3);
  assert.equal(word.now().status.error, undefined);
  assert.equal(word.now().status.isProcessing, true);

  // Nothing is saved after the person left the screen.
  word.screen.close();
  runs[1].resolve(new Uint8Array(1));
  await word.screen.settle(3);
  assert.deepEqual(saved, []);

  // Cancel while a workbook is read: it is not laid out any more.
  const excel = open('ExcelToPDF');
  excel.now().onSelect([new File(['PK'], 'big.xlsx')]);
  await excel.screen.settle(3);
  excel.now().onConvert();
  await excel.screen.settle(3);
  excel.now().onCancel();
  reading.resolve({});
  await excel.screen.settle(3);
  assert.equal(drawn, 0);

  // PDF to Word looks at the first bytes, not only at the name.
  const back = open('PDFToWord');
  back.now().onSelect([new File(['PK'], 'really-a-zip.pdf')]);
  await back.screen.settle(3);
  assert.equal(back.now().file, null);
  assert.equal(back.now().status.error, english['error.pdfNotPdf']);
});
