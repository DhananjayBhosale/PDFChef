import { type PDFDocument, PDFImage, PngEmbedder } from 'pdf-lib';
import { inOrder } from './mapWithConcurrency.ts';
import type { PixelResults } from './pixelJobs.ts';
import { holdPixels, pixelJobsAtOnce, runPixelJob } from './pixelPool.ts';

/** Width times height as a PNG's first chunk gives them; 0 when the file is too short to be one. */
const pngPixels = (data: ArrayBuffer) => (data.byteLength < 24 ? 0 : new DataView(data).getUint32(16) * new DataView(data).getUint32(20));

/**
 * pdf-lib unpacks a PNG and packs its pixels again on the main thread: four phone screenshots froze
 * the screen for 1.5 seconds. A worker does the same work here, and the browser packs the pixels.
 */
export const readPng = async (data: ArrayBuffer): Promise<PixelResults['png'] | null> => {
  const release = await holdPixels(pngPixels(data));
  try {
    return await runPixelJob<'png'>({ kind: 'png', data });
  } finally {
    release();
  }
};

const embedReadPng = async (pdfDoc: PDFDocument, { width, height, colours, alpha }: PixelResults['png']) => {
  const { context } = pdfDoc;
  const common = { Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: 8, Filter: 'FlateDecode' };
  const image = PDFImage.of(context.nextRef(), pdfDoc, Object.assign(Object.create(PngEmbedder.prototype) as PngEmbedder, {
    width,
    height,
    async embedIntoContext(_: unknown, ref: PDFImage['ref']) {
      const SMask = alpha ? context.register(context.stream(alpha, { ...common, ColorSpace: 'DeviceGray', Decode: [0, 1] })) : undefined;
      context.assign(ref, context.stream(colours, { ...common, ColorSpace: 'DeviceRGB', SMask }));
      return ref;
    },
  }));
  await image.embed();
  return image;
};

/** Puts a PNG into the document. Without a worker, or with a file it cannot read, pdf-lib does it and says what is wrong. */
export const embedPng = async (pdfDoc: PDFDocument, data: ArrayBuffer, reading = readPng(data)) => {
  const read = await reading;
  return read ? embedReadPng(pdfDoc, read) : pdfDoc.embedPng(data);
};

/** Puts JPEG and PNG files into the document and hands them over in order; several are read at a time. */
export async function* embedPictures(pdfDoc: PDFDocument, files: File[], unsupported: (file: File) => Error): AsyncGenerator<PDFImage, void, undefined> {
  const read = async (index: number) => {
    const { type } = files[index];
    if (type !== 'image/jpeg' && type !== 'image/png') throw unsupported(files[index]);
    const data = await files[index].arrayBuffer();
    return { type, data, png: type === 'image/png' ? await readPng(data) : null };
  };
  for await (const { type, data, png } of inOrder(files.length, pixelJobsAtOnce(), read)) {
    yield type === 'image/jpeg' ? await pdfDoc.embedJpg(data) : await embedPng(pdfDoc, data, Promise.resolve(png));
  }
}
