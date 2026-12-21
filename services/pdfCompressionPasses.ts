import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  decodePDFRawStream,
  type PDFObject,
} from 'pdf-lib';
import pako from 'pako';

/**
 * The parts of Compress PDF that need no canvas: undoing PNG and TIFF predictors so a Flate picture
 * can be re-encoded, and the clean-up passes that shrink a file without touching how any page looks
 * (review, Jul 2026: "10.6 MB compressed to 10.03 MB, high, medium, low all tried").
 */

const name = (value: string) => PDFName.of(value);

const numberIn = (dict: PDFDict | undefined, key: string): number | undefined => {
  const value = dict?.lookup(name(key));
  return value instanceof PDFNumber ? value.asNumber() : undefined;
};

/**
 * The raw samples of predicted rows (PDF DecodeParms Predictor 2 or 10–15), or null when the data
 * does not have the size the parameters promise. Only 8-bit samples are handled.
 */
export const undoPredictor = (
  data: Uint8Array,
  predictor: number,
  columns: number,
  colors: number,
  rows: number,
): Uint8Array | null => {
  const stride = columns * colors;
  if (predictor === 1) return data.length >= stride * rows ? data.subarray(0, stride * rows) : null;
  if (predictor === 2) {
    if (data.length < stride * rows) return null;
    const out = data.slice(0, stride * rows);
    for (let row = 0; row < rows; row += 1) {
      const start = row * stride;
      for (let index = colors; index < stride; index += 1) out[start + index] = (out[start + index] + out[start + index - colors]) & 0xff;
    }
    return out;
  }
  if (predictor < 10 || predictor > 15) return null;
  if (data.length < (stride + 1) * rows) return null;
  const out = new Uint8Array(stride * rows);
  for (let row = 0; row < rows; row += 1) {
    const type = data[row * (stride + 1)];
    const source = row * (stride + 1) + 1;
    const target = row * stride;
    for (let index = 0; index < stride; index += 1) {
      const raw = data[source + index];
      const left = index >= colors ? out[target + index - colors] : 0;
      const up = row > 0 ? out[target - stride + index] : 0;
      const upLeft = row > 0 && index >= colors ? out[target - stride + index - colors] : 0;
      let value: number;
      switch (type) {
        case 0: value = raw; break;
        case 1: value = raw + left; break;
        case 2: value = raw + up; break;
        case 3: value = raw + ((left + up) >> 1); break;
        case 4: {
          const estimate = left + up - upLeft;
          const toLeft = Math.abs(estimate - left);
          const toUp = Math.abs(estimate - up);
          const toUpLeft = Math.abs(estimate - upLeft);
          value = raw + (toLeft <= toUp && toLeft <= toUpLeft ? left : toUp <= toUpLeft ? up : upLeft);
          break;
        }
        default: return null;
      }
      out[target + index] = value & 0xff;
    }
  }
  return out;
};

/**
 * The 8-bit samples of a Flate or unfiltered picture, predictors undone, or null when the picture
 * is stored some other way. `channels` is what its colour space says.
 */
export const imageSamples = (stream: PDFRawStream, width: number, height: number, channels: number): Uint8Array | null => {
  const filter = stream.dict.lookup(name('Filter'));
  const filterName = filter instanceof PDFArray
    ? (filter.size() === 1 ? filter.lookup(0)?.toString() : 'many')
    : filter?.toString();
  let data: Uint8Array;
  if (filterName === undefined) data = stream.getContents();
  else if (filterName === '/FlateDecode') {
    const parms = stream.dict.lookup(name('DecodeParms'));
    const plain = PDFRawStream.of(stream.dict.clone(), stream.getContents());
    plain.dict.delete(name('DecodeParms'));
    data = decodePDFRawStream(plain).decode();
    if (parms instanceof PDFDict) {
      const predictor = numberIn(parms, 'Predictor') ?? 1;
      if ((numberIn(parms, 'BitsPerComponent') ?? 8) !== 8) return null;
      if ((numberIn(parms, 'Colors') ?? 1) !== channels || (numberIn(parms, 'Columns') ?? 1) !== width) return null;
      const undone = undoPredictor(data, predictor, width, channels, height);
      if (!undone) return null;
      data = undone;
    } else if (parms !== undefined) return null;
  } else return null;
  return data.length >= width * height * channels ? data.subarray(0, width * height * channels) : null;
};

/** The JPEG without its EXIF block, so a browser decodes the stored pixels as a PDF reader shows them. */
export const withoutExif = (bytes: Uint8Array): Uint8Array => {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const keep: Array<[number, number]> = [[0, 2]];
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return bytes;
    const marker = bytes[at + 1];
    if (marker === 0xda) break;
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    const isExif = marker === 0xe1 && bytes[at + 4] === 0x45 && bytes[at + 5] === 0x78 && bytes[at + 6] === 0x69 && bytes[at + 7] === 0x66;
    if (!isExif) keep.push([at, at + 2 + length]);
    at += 2 + length;
  }
  keep.push([at, bytes.length]);
  const size = keep.reduce((total, [start, end]) => total + end - start, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const [start, end] of keep) {
    out.set(bytes.subarray(start, end), offset);
    offset += end - start;
  }
  return out;
};

/* ------------------------------------------------------------ passes --- */

const children = (object: PDFObject | undefined): PDFObject[] => {
  if (object instanceof PDFDict) return [...object.entries()].map(([, value]) => value);
  if (object instanceof PDFArray) return object.asArray();
  if (object instanceof PDFStream) return [...object.dict.entries()].map(([, value]) => value);
  return [];
};

/**
 * Delete every object no page, form, outline or document-information entry can reach: pictures of
 * pages an earlier tool deleted, superseded copies from incremental saves, old cross-reference
 * streams. Nothing a reader can show is lost. Returns how many objects were removed.
 */
export const dropUnreachableObjects = (pdfDoc: PDFDocument): number => {
  const { context } = pdfDoc;
  const reachable = new Set<string>();
  const pending: PDFObject[] = [];
  for (const key of ['Root', 'Info']) {
    const value = (context.trailerInfo as Record<string, PDFObject | undefined>)[key];
    if (value) pending.push(value);
  }
  while (pending.length) {
    const object = pending.pop();
    if (object instanceof PDFRef) {
      const tag = object.toString();
      if (reachable.has(tag)) continue;
      reachable.add(tag);
      pending.push(...children(context.lookup(object)));
    } else pending.push(...children(object));
  }
  if (reachable.size === 0) return 0;
  let removed = 0;
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (reachable.has(ref.toString())) continue;
    context.delete(ref);
    removed += 1;
  }
  return removed;
};

const fnv = (bytes: Uint8Array, seed: string) => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) hash = Math.imul(hash ^ seed.charCodeAt(index), 0x01000193);
  for (let index = 0; index < bytes.length; index += 1) hash = Math.imul(hash ^ bytes[index], 0x01000193);
  return `${hash >>> 0}:${bytes.length}`;
};

const sameBytes = (a: Uint8Array, b: Uint8Array) => {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
  return true;
};

const replaceRefs = (object: PDFObject | undefined, map: Map<string, PDFRef>, seen: Set<PDFObject>) => {
  if (!object || seen.has(object)) return;
  seen.add(object);
  const dict = object instanceof PDFStream ? object.dict : object instanceof PDFDict ? object : null;
  if (dict) {
    for (const [key, value] of dict.entries()) {
      if (value instanceof PDFRef) {
        const target = map.get(value.toString());
        if (target) dict.set(key, target);
      } else replaceRefs(value, map, seen);
    }
    return;
  }
  if (object instanceof PDFArray) {
    object.asArray().forEach((value, index) => {
      if (value instanceof PDFRef) {
        const target = map.get(value.toString());
        if (target) object.set(index, target);
      } else replaceRefs(value, map, seen);
    });
  }
};

/**
 * Keep one copy of streams that are byte-for-byte the same (a logo stored once per page, a font
 * embedded again for every page). Returns how many copies were merged away.
 */
export const mergeDuplicateStreams = (pdfDoc: PDFDocument): number => {
  const { context } = pdfDoc;
  const firstOf = new Map<string, Array<[PDFRef, PDFRawStream]>>();
  const map = new Map<string, PDFRef>();
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const contents = object.getContents();
    if (contents.length < 256) continue;
    const dictText = object.dict.toString();
    const key = fnv(contents, dictText);
    const candidates = firstOf.get(key) ?? [];
    const twin = candidates.find(([, other]) => other.dict.toString() === dictText && sameBytes(other.getContents(), contents));
    if (twin) {
      map.set(ref.toString(), twin[0]);
      continue;
    }
    candidates.push([ref, object]);
    firstOf.set(key, candidates);
  }
  if (map.size === 0) return 0;
  const seen = new Set<PDFObject>();
  for (const [, object] of context.enumerateIndirectObjects()) replaceRefs(object, map, seen);
  for (const key of ['Root', 'Info']) {
    const value = (context.trailerInfo as Record<string, PDFObject | undefined>)[key];
    replaceRefs(value, map, seen);
  }
  for (const [ref] of context.enumerateIndirectObjects()) if (map.has(ref.toString())) context.delete(ref);
  return map.size;
};

/**
 * Flate-compress streams stored with no filter at all (page text from some writers, raw pictures),
 * keeping XMP metadata readable as PDF/A requires. Returns the bytes saved.
 */
export const deflateUnfilteredStreams = (pdfDoc: PDFDocument): number => {
  let saved = 0;
  for (const [ref, object] of pdfDoc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const { dict } = object;
    if (dict.has(name('Filter')) || dict.has(name('DecodeParms'))) continue;
    if (dict.lookup(name('Type'))?.toString() === '/Metadata') continue;
    const contents = object.getContents();
    if (contents.length < 128) continue;
    const packed = pako.deflate(contents);
    if (packed.length >= contents.length * 0.95) continue;
    const next = dict.clone();
    next.set(name('Filter'), name('FlateDecode'));
    next.set(name('Length'), PDFNumber.of(packed.length));
    pdfDoc.context.assign(ref, PDFRawStream.of(next, packed));
    saved += contents.length - packed.length;
  }
  return saved;
};

/** Page thumbnails and private application data (Illustrator's PieceInfo): readers draw neither. */
export const dropPageExtras = (pdfDoc: PDFDocument): void => {
  for (const page of pdfDoc.getPages()) {
    page.node.delete(name('Thumb'));
    page.node.delete(name('PieceInfo'));
  }
  pdfDoc.catalog.delete(name('PieceInfo'));
};

/** Every lossless pass, in the order that lets each find the most. */
export const runLosslessPasses = (pdfDoc: PDFDocument) => {
  dropPageExtras(pdfDoc);
  const merged = mergeDuplicateStreams(pdfDoc);
  const deflated = deflateUnfilteredStreams(pdfDoc);
  const removed = dropUnreachableObjects(pdfDoc);
  return { merged, deflated, removed };
};
