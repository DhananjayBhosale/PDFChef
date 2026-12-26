import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateSync, inflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { asDevice, workers } from './pixelWorkerNode.ts';
import { embedPictures } from '../../services/pictureEmbedding.ts';

/** A PNG of random pixels, `channels` bytes each. */
const png = (name: string, width: number, height: number, channels: 3 | 4) => {
  const chunk = (type: string, data: Uint8Array) => {
    const bytes = Buffer.alloc(12 + data.length);
    bytes.writeUInt32BE(data.length, 0);
    bytes.write(type, 4, 'latin1');
    bytes.set(data, 8);
    return bytes;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, channels === 4 ? 6 : 2], 8);
  const rows = Buffer.from(Array.from({ length: height * (width * channels + 1) }, (_, index) => (index % (width * channels + 1) === 0 ? 0 : (index * 7919 + width * 31) % 256)));
  return new File([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', new Uint8Array())], name, { type: 'image/png' });
};
const unsupported = (file: File) => new Error(`cannot take ${file.type}`);

/** Every picture in the saved PDF: what its dictionary says, and its pixels. */
const picturesOf = async (files: File[]) => {
  const pdf = await PDFDocument.create();
  for await (const image of embedPictures(pdf, files, unsupported)) pdf.addPage([image.width, image.height]).drawImage(image, { x: 0, y: 0 });
  const saved = await PDFDocument.load(await pdf.save());
  return saved.getPages().map((page) => {
    const xObjects = page.node.Resources()!.lookup(PDFName.of('XObject')) as unknown as { values(): never[] };
    const read = (stream: PDFRawStream) => ({
      dictionary: ['Width', 'Height', 'BitsPerComponent', 'ColorSpace', 'Decode'].map((key) => String(stream.dict.get(PDFName.of(key)))),
      pixels: Buffer.from(inflateSync(stream.contents)).toString('hex'),
    });
    const image = saved.context.lookup(xObjects.values()[0]) as PDFRawStream;
    const alpha = image.dict.lookup(PDFName.of('SMask')) as PDFRawStream | undefined;
    return { image: read(image), alpha: alpha ? read(alpha) : null };
  });
};

// A PNG is unpacked and packed by a worker. The PDF must not show it.
test('a PNG read by a worker looks the same in the PDF as one pdf-lib reads, see-through parts too', async () => {
  const files = [png('a.png', 40, 30, 4), png('b.png', 7, 90, 3), png('c.png', 1, 1, 4)];
  const byPdfLib = await picturesOf(files);
  assert.equal(workers.length, 0, 'no worker without a browser');
  asDevice(4);
  const byWorker = await picturesOf(files);
  assert.equal(workers.length, 3);
  assert.deepEqual(byWorker, byPdfLib);
  assert.deepEqual(byWorker.map(({ image, alpha }) => [image.dictionary[0], alpha !== null]), [['40', true], ['7', false], ['1', true]]);
});

test('a file that is no PNG, and a kind no PDF takes, say so', async () => {
  asDevice(4);
  await assert.rejects(picturesOf([png('a.png', 4, 4, 3), new File(['hello'], 'b.png', { type: 'image/png' })]), (error) => /not a PNG file/.test(String(error)));
  await assert.rejects(picturesOf([new File(['hello'], 'b.gif', { type: 'image/gif' })]), /cannot take image\/gif/);
});
