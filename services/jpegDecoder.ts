/**
 * PDF.js lets the browser unpack a JPEG through `ImageDecoder`. Safari and iPhones have none, so there
 * it unpacked each scanned page with its own JavaScript: 70 ms a page where the browser needs 10.
 * This gives its worker the few parts of `ImageDecoder` that it uses.
 */
interface JpegInit {
  data: Uint8Array<ArrayBuffer>;
  desiredWidth?: number;
  desiredHeight?: number;
}

const PROFILE = 'ICC_PROFILE\0';

/** A picture cut short is left to PDF.js, which shows the part that is there. */
const isWhole = (data: Uint8Array) => {
  let end = data.length;
  // Files often carry padding behind the picture.
  while (end > 2 && (data[end - 1] === 0 || data[end - 1] === 10 || data[end - 1] === 13)) end -= 1;
  return data[end - 2] === 0xff && data[end - 1] === 0xd9;
};

/** The picture without its own colour profile: the PDF says what its colours are, and PDF.js reads only that. */
export const withoutProfile = (data: Uint8Array<ArrayBuffer>) => {
  let plain = data;
  for (let at = 2; at + 4 < data.length && data[at] === 0xff && data[at + 1] !== 0xda;) {
    const isProfile = data[at + 1] === 0xe2 && [...PROFILE].every((letter, index) => data[at + 4 + index] === letter.charCodeAt(0));
    if (isProfile) {
      if (plain === data) plain = data.slice();
      plain.fill(0, at + 4, at + 4 + PROFILE.length);
    }
    at += 2 + (data[at + 2] << 8 | data[at + 3]);
  }
  return plain;
};

/**
 * Safari gives up at a damaged place and leaves everything behind it one plain grey, without an error.
 * PDF.js reads on, so it gets each picture whose last corner is like that.
 */
const stopsEarly = (image: ImageBitmap) => {
  const corner = new OffscreenCanvas(8, 8).getContext('2d')!;
  corner.drawImage(image, 8 - image.width, 8 - image.height);
  const { data } = corner.getImageData(0, 0, 8, 8);
  return data.every((value, index) => index % 4 === 3 || Math.abs(value - 128) <= 1) || data.every((value, index) => index % 4 === 3 || value === 0);
};

export class JpegDecoder {
  static async isTypeSupported(type: string) {
    return type === 'image/jpeg';
  }

  private readonly init: JpegInit;

  constructor(init: JpegInit) {
    this.init = init;
  }

  async decode() {
    const { data, desiredWidth, desiredHeight } = this.init;
    if (!isWhole(data)) throw new Error('The picture is cut short');
    const image = await createImageBitmap(
      new Blob([withoutProfile(data)], { type: 'image/jpeg' }),
      desiredWidth ? { resizeWidth: desiredWidth, resizeHeight: desiredHeight, resizeQuality: 'high' } : {},
    );
    if (stopsEarly(image)) {
      image.close();
      throw new Error('The picture is damaged');
    }
    // PDF.js asks a decoded frame for the size it was given.
    return { image: Object.assign(image, { displayWidth: image.width, displayHeight: image.height }) };
  }

  close() {}
}

if (typeof ImageDecoder === 'undefined') (globalThis as { ImageDecoder?: unknown }).ImageDecoder = JpegDecoder;
