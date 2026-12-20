import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PDFDocument, PDFName, PDFOperator, StandardFonts, beginText, endText, moveText, setFontAndSize, showText,
} from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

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
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// Round 05 #3: every redrawn paragraph of a tagged PDF lost its structure tag, because the new
// text was drawn outside any marked content. The clearance now reports the removed text's tag and
// marked-content id, and the redraw draws inside the same `/Tag <</MCID n>> BDC … EMC`.
test('removing a tagged paragraph reports its tag and id for the redraw', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 200]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const fontKey = page.node.newFontDictionary('F1', font.ref);
  page.pushOperators(
    PDFOperator.of('BDC' as never, [PDFName.of('H1'), '<< /MCID 7 >>']),
    beginText(), setFontAndSize(fontKey, 14), moveText(20, 150), showText(font.encodeText('Tagged heading')), endText(),
    PDFOperator.of('EMC' as never),
    beginText(), setFontAndSize(fontKey, 14), moveText(20, 60), showText(font.encodeText('Untagged words')), endText(),
  );
  const bytes = await doc.save({ useObjectStreams: false });
  const cleared = await clearNativePdfTextInAreas(bytes, [
    { pageIndex: 0, pdfRect: [10, 140, 200, 170] },
    { pageIndex: 0, pdfRect: [10, 50, 200, 80] },
  ] as never);
  assert.equal(cleared.uncleared, 0);
  assert.deepEqual(cleared.tags, [{ tag: 'H1', mcid: 7 }, null]);
  // The operators the redraw writes are read back by PDF.js as marked content with that id.
  const redrawn = await PDFDocument.load(cleared.bytes);
  const target = redrawn.getPage(0);
  const redrawFont = await redrawn.embedFont(StandardFonts.Helvetica);
  target.pushOperators(PDFOperator.of('BDC' as never, [PDFName.of('H1'), '<< /MCID 7 >>']));
  target.drawText('Edited heading', { x: 20, y: 150, size: 14, font: redrawFont });
  target.pushOperators(PDFOperator.of('EMC' as never));
  const opened = await pdfjs.getDocument({ data: await redrawn.save() }).promise;
  const items = (await (await opened.getPage(1)).getTextContent({ includeMarkedContent: true } as never)).items as Array<{ type?: string; tag?: string; id?: string; str?: string }>;
  const start = items.findIndex((item) => item.type === 'beginMarkedContentProps' && item.tag === 'H1');
  assert.ok(start >= 0, 'the redrawn text is inside an H1 marked-content section');
  assert.match(items[start].id ?? '', /7$/);
  assert.ok(items.slice(start).some((item) => item.str === 'Edited heading'));
  // pdfDocument.ts writes exactly these operators around a redrawn paragraph's pieces.
  const source = readFileSync(resolve(root, 'services/pdfDocument.ts'), 'utf8');
  assert.match(source, /PDFOperator\.of\('BDC' as never, \[PDFName\.of\(marked\.tag\), `<< \/MCID \$\{marked\.mcid\} >>`\]\)/);
  assert.match(source, /if \(marked\) page\.pushOperators\(PDFOperator\.of\('EMC' as never\)\)/);
});

