import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import {
  PDFDocument, PDFName, PDFNumber, PDFOperator, StandardFonts, beginText, cmyk, endText, moveText, rgb, setFontAndSize, showText,
} from 'pdf-lib';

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
const { preflightPageRewrite } = await import('../../services/pdfNativeTextEditor.ts');

const page = async (draw: (doc: PDFDocument) => Promise<void>) => {
  const doc = await PDFDocument.create();
  await draw(doc);
  return doc.save({ useObjectStreams: false });
};

// Round 04 #1, round 02: InDesign pages with Pantone spot (Separation) colours, some with a Lab
// alternate. PDFium writes those back as black once a page is regenerated, so every edit was
// refused at Save. The page is now asked first, and only pages that would lose a colour are refused.
test('a page whose spot colour PDFium would turn black is found before any edit', async () => {
  const spot = await page(async (doc) => {
    const p = doc.addPage([300, 200]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const tint = doc.context.obj({ FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [0, 0.5, 1, 0], N: 1 });
    const separation = doc.context.obj([PDFName.of('Separation'), PDFName.of('PANTONE 1505 C'), PDFName.of('DeviceCMYK'), tint]);
    p.node.Resources()!.set(PDFName.of('ColorSpace'), doc.context.obj({ CS0: separation }));
    const fontKey = p.node.newFontDictionary('F1', font.ref);
    p.pushOperators(
      beginText(), setFontAndSize(fontKey, 14), moveText(20, 100),
      PDFOperator.of('cs' as never, [PDFName.of('CS0')]), PDFOperator.of('scn' as never, [PDFNumber.of(1)]),
      showText(font.encodeText('Spot colour words')), endText(),
    );
  });
  const plain = await page(async (doc) => {
    const p = doc.addPage([300, 200]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    p.drawText('Plain red words', { x: 20, y: 120, size: 14, color: rgb(0.8, 0.1, 0.1), font });
    p.drawText('Process colour words', { x: 20, y: 80, size: 14, color: cmyk(0, 0.2, 0.2, 0.1), font });
  });
  const refused = await preflightPageRewrite(spot, 0);
  assert.equal(refused.ok, false);
  assert.ok(refused.lost.some((colour) => colour.startsWith('1/')), 'the spot-coloured text loses its colour');
  const kept = await preflightPageRewrite(plain, 0);
  assert.equal(kept.ok, true, 'RGB and DeviceCMYK text keep their colours, so such pages stay editable');
  assert.deepEqual(kept.lost, []);
});
