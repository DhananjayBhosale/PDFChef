import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { PDFDocument, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream } from 'pdf-lib';

// The editor is browser code: Vite resolves its extensionless imports and its `?url` WASM import.
const wasmPath = new URL('../../node_modules/@embedpdf/pdfium/dist/pdfium.wasm', import.meta.url);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@embedpdf/pdfium/pdfium.wasm?url') {
      return { url: `data:text/javascript,export default ${encodeURIComponent(JSON.stringify(wasmPath.href))}`, shortCircuit: true };
    }
    if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]s$/.test(specifier) && context.parentURL?.includes('/services/')) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, options?: RequestInit) => (
  String(input).startsWith('file:') ? new Response(readFileSync(new URL(String(input)))) : realFetch(input, options)
)) as typeof fetch;
const { clearNativePdfTextInAreas } = await import('../../services/pdfNativeTextEditor.ts');
const { readPageDrawing } = await import('../../services/pdfTextBlocks.ts');

/** A Microsoft Print to PDF style page: everything under a 0.25 CTM, headings in fill+stroke. */
const fakeBoldPage = async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.node.setFontDictionary(PDFName.of('F1'), font.ref);
  const content = [
    '0.25 0 0 0.25 0 0 cm',
    'q 0 0 0 rg 0 0 0 RG 6 w BT 2 Tr /F1 96 Tf 400 2800 Td (Heading) Tj ET Q',
    'q 0 0 0 rg BT 0 Tr /F1 48 Tf 400 2400 Td (Remove me) Tj ET Q',
  ].join('\n');
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(content)));
  return new Uint8Array(await doc.save());
};

const pageContent = async (bytes: Uint8Array) => {
  const doc = await PDFDocument.load(bytes);
  const contents = doc.getPages()[0].node.Contents();
  const streams = contents && 'asArray' in contents
    ? (contents as any).asArray().map((ref: any) => doc.context.lookup(ref)) : [contents];
  return streams.map((stream: any) => Buffer.from(stream instanceof PDFRawStream
    ? decodePDFRawStream(stream).decode() : stream.getContents()).toString('latin1')).join('\n');
};

test('rewriting a page keeps fake-bold text as thin as it was, in the scale it is now written at', async () => {
  const input = await fakeBoldPage();
  // "Remove me" sits at 100,600 in page space, 48 * 0.25 = 12 pt high.
  const plain = await clearNativePdfTextInAreas(input, [{ pageIndex: 0, pdfRect: [95, 595, 180, 615] } as any]);
  const fixed = await clearNativePdfTextInAreas(input, [{ pageIndex: 0, pdfRect: [95, 595, 180, 615] } as any], new Map([[0, [{ fontSize: 96, matrixScale: 0.25, ctmScale: 0.25 }, { fontSize: 48, matrixScale: 0.25, ctmScale: 1 }]]]));
  const width = (content: string) => Number(content.match(/([\d.]+) w[^\n]*?2 Tr/)?.[1]);
  const plainContent = await pageContent(plain.bytes);
  assert.doesNotMatch(plainContent, /Remove me/);
  // Without the correction PDFium writes the stroke 6 units wide in unscaled space: a blob.
  assert.equal(width(plainContent), 6);
  const fixedContent = await pageContent(fixed.bytes);
  assert.ok(Math.abs(width(fixedContent) - 1.5) < 1e-3);
});

test('extraction reads the scale fake-bold text is drawn at', () => {
  const OPS = { save: 10, restore: 11, transform: 12, beginText: 31, setTextRenderingMode: 38, setFont: 37, showText: 44 } as Record<string, number>;
  const drawing = readPageDrawing({
    fnArray: [12, 31, 37, 38, 44],
    argsArray: [[0.75, 0, 0, -0.75, 0, 792], [], ['F1', 12], [2], [[]]],
  }, OPS);
  assert.deepEqual(drawing.strokedText, [{ fontSize: 12, matrixScale: 0.75, ctmScale: 0.75 }]);
});

