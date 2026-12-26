import assert from 'node:assert/strict';
import test from 'node:test';
import { JpegDecoder, withoutProfile } from '../../services/jpegDecoder.ts';

const segment = (marker: number, body: string) => [0xff, marker, 0, body.length + 2, ...Buffer.from(body, 'latin1')];
const jpeg = (...segments: number[][]) => new Uint8Array([0xff, 0xd8, ...segments.flat(), 0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9]);

/** The browser's side: the picture's size and what its last corner shows. */
const withBrowser = async (corner: number[], run: (seen: { bytes?: Uint8Array; options?: ImageBitmapOptions; closed: number }) => Promise<void>) => {
  const seen: { bytes?: Uint8Array; options?: ImageBitmapOptions; closed: number } = { closed: 0 };
  const real = { createImageBitmap: globalThis.createImageBitmap, OffscreenCanvas: globalThis.OffscreenCanvas };
  Object.assign(globalThis, {
    createImageBitmap: async (blob: Blob, options: ImageBitmapOptions) => {
      seen.bytes = new Uint8Array(await blob.arrayBuffer());
      seen.options = options;
      return { width: options.resizeWidth ?? 900, height: options.resizeHeight ?? 1200, close: () => { seen.closed += 1; } };
    },
    OffscreenCanvas: class {
      getContext() {
        return { drawImage() {}, getImageData: () => ({ data: Uint8ClampedArray.from({ length: 256 }, (_, index) => corner[index % 4]) }) };
      }
    },
  });
  try { await run(seen); } finally { Object.assign(globalThis, real); }
};
const white = [255, 255, 255, 255];

test('a JPEG is unpacked by the browser, at the size PDF.js asks for', () => withBrowser(white, async (seen) => {
  const { image } = await new JpegDecoder({ data: jpeg() }).decode();
  assert.deepEqual([image.displayWidth, image.displayHeight], [900, 1200]);
  const small = await new JpegDecoder({ data: jpeg(), desiredWidth: 450, desiredHeight: 600 }).decode();
  assert.deepEqual([small.image.displayWidth, small.image.displayHeight], [450, 600]);
  assert.equal(seen.options?.resizeQuality, 'high');
}));

test('the picture\'s own colour profile is left out, and the bytes PDF.js holds stay as they are', () => withBrowser(white, async (seen) => {
  const data = jpeg(segment(0xe0, 'JFIF\0'), segment(0xe2, 'ICC_PROFILE\0\x01\x01profile'));
  const before = data.slice();
  await new JpegDecoder({ data }).decode();
  assert.ok(!Buffer.from(seen.bytes!).includes('ICC_PROFILE'));
  assert.equal(seen.bytes!.length, data.length);
  assert.deepEqual(data, before);
  const other = jpeg(segment(0xe2, 'MPF\0 another kind'));
  assert.equal(withoutProfile(other), other);
}));

test('a picture that is cut short or damaged is left to PDF.js, which shows what is there', async () => {
  await withBrowser(white, async (seen) => {
    await assert.rejects(new JpegDecoder({ data: jpeg().subarray(0, -3) }).decode());
    assert.equal(seen.bytes, undefined);
    // Padding behind a whole picture is not a cut.
    await new JpegDecoder({ data: new Uint8Array([...jpeg(), 0, 0, 10]) }).decode();
  });
  for (const nothing of [[128, 128, 128, 255], [0, 0, 0, 0]]) {
    await withBrowser(nothing, async (seen) => {
      await assert.rejects(new JpegDecoder({ data: jpeg() }).decode());
      assert.equal(seen.closed, 1);
    });
  }
});

test('PDF.js is told that only JPEG is there', async () => {
  assert.equal(await JpegDecoder.isTypeSupported('image/jpeg'), true);
  assert.equal(await JpegDecoder.isTypeSupported('image/bmp'), false);
});
