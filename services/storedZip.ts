/**
 * A ZIP that stores each file as it is, built as a Blob from the files' own Blobs.
 *
 * Extract Images packed its pictures with JSZip, which read every picture into memory and then built
 * the whole archive there as well: on a photo PDF, the pictures were held two or three times over.
 * Here one picture at a time is read, in slices, for its CRC-32, and the archive's Blob refers to
 * the pictures' own Blobs, so their bytes are not copied into JavaScript again. Pictures are already
 * compressed, so storing them loses nothing.
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** Continues a CRC-32 (ZIP's checksum) over more bytes; start with 0. */
export const crc32 = (bytes: Uint8Array, crc = 0): number => {
  let c = ~crc >>> 0;
  for (let index = 0; index < bytes.length; index += 1) c = CRC_TABLE[(c ^ bytes[index]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
};

const SLICE_BYTES = 8 * 1024 * 1024;
/** The largest offset or size a ZIP without its 64-bit extension can record. */
const ZIP32_LIMIT = 0xffffffff;

const blobCrc32 = async (blob: Blob): Promise<number> => {
  let crc = 0;
  for (let offset = 0; offset < blob.size; offset += SLICE_BYTES) {
    crc = crc32(new Uint8Array(await blob.slice(offset, offset + SLICE_BYTES).arrayBuffer()), crc);
  }
  return crc;
};

const dosTime = (when: Date) => ({
  time: (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1),
  date: (Math.max(0, when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate(),
});

/** Stores `entries` in a ZIP, in order. Fails over 4 GB or 65,535 files (a ZIP without its 64-bit extension). */
export const storedZip = async (
  entries: readonly { name: string; blob: Blob }[],
  onProgress?: (done: number, total: number) => void,
  when = new Date(),
): Promise<Blob> => {
  if (entries.length > 0xffff) throw new RangeError('Too many files for a ZIP');
  const { time, date } = dosTime(when);
  const encoder = new TextEncoder();
  const parts: BlobPart[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  for (const [index, { name, blob }] of entries.entries()) {
    const nameBytes = encoder.encode(name);
    const crc = await blobCrc32(blob);
    if (offset + 30 + nameBytes.length + blob.size > ZIP32_LIMIT) throw new RangeError('ZIP larger than 4 GB');
    // Version 2.0, UTF-8 name (bit 11), stored (method 0); the same fields in both headers.
    const shared = (view: DataView, at: number) => {
      view.setUint16(at, 20, true);
      view.setUint16(at + 2, 0x0800, true);
      view.setUint16(at + 4, 0, true);
      view.setUint16(at + 6, time, true);
      view.setUint16(at + 8, date, true);
      view.setUint32(at + 10, crc, true);
      view.setUint32(at + 14, blob.size, true);
      view.setUint32(at + 18, blob.size, true);
      view.setUint16(at + 22, nameBytes.length, true);
    };
    const local = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    shared(localView, 4);
    local.set(nameBytes, 30);
    const central = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    shared(centralView, 6);
    centralView.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    parts.push(local, blob);
    directory.push(central);
    offset += local.length + blob.size;
    onProgress?.(index + 1, entries.length);
  }
  const directorySize = directory.reduce((sum, header) => sum + header.length, 0);
  if (offset + directorySize + 22 > ZIP32_LIMIT) throw new RangeError('ZIP larger than 4 GB');
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, entries.length, true);
  endView.setUint16(10, entries.length, true);
  endView.setUint32(12, directorySize, true);
  endView.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end], { type: 'application/zip' });
};
