import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, PDFName, PDFRawStream, rgb } from 'pdf-lib';
import { drawTextAsImage } from '../../services/pdfDrawnText.ts';

// A canvas that draws nothing: each drawing comes out as the one-pixel PNG in `picture`.
const ONE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC', 'base64');
// The same picture with a comment, so other bytes: the line drawn before its font was in.
const EARLY = Buffer.concat([ONE.subarray(0, 33), Buffer.from('AAAAA3RFWHRhAGIgd1jx', 'base64'), ONE.subarray(33)]);
let picture = ONE;
const canvas = () => ({
  width: 0,
  height: 0,
  getContext: () => ({ measureText: () => ({ width: 100 }), fillText: () => undefined }),
  toBlob: (done: (blob: Blob) => void) => done(new Blob([picture])),
});

test('pages whose drawn line comes out the same share one picture', async (context) => {
  const before = globalThis.document;
  globalThis.document = { createElement: canvas } as unknown as Document;
  context.after(() => { globalThis.document = before; });
  const pdf = await PDFDocument.create();
  const at = { x: 20, y: 20, size: 24, color: rgb(1, 0, 0) };
  const images = async () => {
    await pdf.flush();
    return pdf.context.enumerateIndirectObjects().filter(([, object]) => (
      object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'))).length;
  };
  // Two pages drawn before the font is in, then four after it: neither pair takes the other's picture.
  for (const next of [EARLY, EARLY, ONE, ONE, ONE, ONE]) {
    picture = next;
    await drawTextAsImage(pdf.addPage(), 'ரகசியம்', at);
  }
  assert.equal(await images(), 2);
  await drawTextAsImage(pdf.getPage(0), 'நகல்', at);
  assert.equal(await images(), 3);
});
