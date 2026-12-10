import { PDFArray, PDFName, PDFNumber, PDFRawStream, PDFRef, type PDFDocument } from 'pdf-lib';
import { readJpegFrame } from './imageIntake.ts';

/**
 * Extract Images used to decode every embedded picture and encode it again as PNG. A photo PDF
 * keeps its photos as JPEG (DCTDecode), so a 279 MB PDF became 1.78 GB of PNGs, all held in memory
 * before zipping. A JPEG that any viewer shows as the PDF does is saved as its original bytes instead.
 */

/** Colour spaces a JPEG viewer shows the same way the PDF does, with the JPEG channel count they need. */
const channelsOf = (colourSpace: unknown): number | null | undefined => {
  if (colourSpace === undefined) return null; // The JPEG's own channels decide, as in PDF.js.
  if (colourSpace instanceof PDFName) {
    if (colourSpace.asString() === '/DeviceRGB') return 3;
    if (colourSpace.asString() === '/DeviceGray') return 1;
    return undefined;
  }
  if (colourSpace instanceof PDFArray && colourSpace.size() === 2) {
    const family = colourSpace.lookup(0);
    const profile = colourSpace.lookup(1);
    if (!(family instanceof PDFName) || family.asString() !== '/ICCBased' || !(profile instanceof PDFRawStream)) return undefined;
    const channels = profile.dict.lookup(PDFName.of('N'));
    if (channels instanceof PDFNumber && (channels.asNumber() === 1 || channels.asNumber() === 3)) return channels.asNumber();
  }
  return undefined;
};

/** Anything here changes how the picture looks in the PDF compared with the JPEG on its own. */
const ALTERING_KEYS = ['SMask', 'Mask', 'ImageMask', 'Decode', 'DecodeParms', 'SMaskInData'];

/**
 * The stored bytes of the image object PDF.js names `ref` ("12R", or "12R3" for generation 3),
 * when they are a plain baseline or progressive JPEG, grey or colour, of the size the PDF says.
 * Null for anything else; the caller then encodes PDF.js's pixels as PNG.
 */
/** pdf-lib's reference for PDF.js's "12R" (generation 0) or "12R3". */
const refOf = (ref: string): PDFRef | null => {
  const match = /^(\d+)R(\d*)$/.exec(ref);
  return match ? PDFRef.of(Number(match[1]), match[2] ? Number(match[2]) : 0) : null;
};

export const originalJpegBytes = (doc: PDFDocument, ref: string): Uint8Array | null => {
  const pdfRef = refOf(ref);
  if (!pdfRef) return null;
  const image = doc.context.lookup(pdfRef);
  if (!(image instanceof PDFRawStream)) return null;
  const { dict } = image;
  if (dict.lookup(PDFName.of('Subtype'))?.toString() !== '/Image') return null;
  const filter = dict.lookup(PDFName.of('Filter'));
  const only = filter instanceof PDFArray && filter.size() === 1 ? filter.lookup(0) : filter;
  if (!(only instanceof PDFName) || only.asString() !== '/DCTDecode') return null;
  if (ALTERING_KEYS.some((key) => dict.has(PDFName.of(key)))) return null;
  const bits = dict.lookup(PDFName.of('BitsPerComponent'));
  if (bits !== undefined && !(bits instanceof PDFNumber && bits.asNumber() === 8)) return null;
  const channels = channelsOf(dict.lookup(PDFName.of('ColorSpace')));
  if (channels === undefined) return null;

  const bytes = image.getContents();
  const frame = readJpegFrame(bytes);
  if (!frame || frame.marker > 0xc2 || (frame.components !== 1 && frame.components !== 3)) return null;
  if (channels !== null && frame.components !== channels) return null;
  const width = dict.lookup(PDFName.of('Width'));
  const height = dict.lookup(PDFName.of('Height'));
  if (!(width instanceof PDFNumber) || !(height instanceof PDFNumber)) return null;
  if (frame.width !== width.asNumber() || frame.height !== height.asNumber()) return null;
  return bytes;
};

/**
 * Reads original JPEGs from the file, parsing it with pdf-lib once, on the first picture asked for.
 * An encrypted or unreadable file gives null for every picture (pdf-lib refuses an encrypted file,
 * and its stored bytes would be ciphertext anyway). pdf-lib holds its own copy of every stream, so a
 * JPEG it has handed over is let go: ask for each picture once.
 */
export const createOriginalJpegReader = (load: () => Promise<PDFDocument>) => {
  let doc: Promise<PDFDocument | null> | undefined;
  return async (ref: string): Promise<Uint8Array | null> => {
    doc ??= load().catch(() => null);
    const loaded = await doc;
    if (!loaded || loaded.isEncrypted) return null;
    try {
      const bytes = originalJpegBytes(loaded, ref);
      if (bytes) loaded.context.delete(refOf(ref)!);
      return bytes;
    } catch {
      return null;
    }
  };
};
