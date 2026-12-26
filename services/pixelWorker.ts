/** Runs the pixel jobs off the main thread, so the screen stays free and several pictures are made at once. */
import pako from 'pako';
// pdf-lib's own reader, so a PNG looks the same as when pdf-lib puts it in.
import { PNG } from 'pdf-lib/es/utils/png.js';
import { inkColour, rgbaOf, type PixelJob, type PixelReply, type PixelRequest, type PixelResults } from './pixelJobs.ts';

// The project's types are the page's (DOM), not a worker's: only what is used here is named.
const scope = self as unknown as { postMessage(message: PixelReply, transfer?: Transferable[]): void; onmessage: ((event: MessageEvent<PixelRequest>) => void) | null };

const canvasOf = (width: number, height: number, options?: CanvasRenderingContext2DSettings) => {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', options);
  if (!context) throw new Error('No canvas in this worker');
  return { canvas, context };
};
const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
/** Safari's own packing is quick, but a third larger. */
const packsPoorly = /AppleWebKit/.test(navigator.userAgent) && !/Chrome/.test(navigator.userAgent);
const packed = async (bytes: Uint8Array) => (packsPoorly ? pako.deflate(bytes) : packedByBrowser(bytes));
const packedByBrowser = (bytes: Uint8Array) => new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer().then((buffer) => new Uint8Array(buffer));
const release = (canvas: OffscreenCanvas) => { canvas.width = 0; canvas.height = 0; };

const jobs: { [K in keyof PixelResults]: (job: Extract<PixelJob, { kind: K }>) => Promise<PixelResults[K]> } = {
  async encode({ picture, type, quality }) {
    const { canvas, context } = canvasOf(picture.width, picture.height, { willReadFrequently: true });
    context.drawImage(picture, 0, 0);
    picture.close();
    const blob = await canvas.convertToBlob({ type, quality });
    release(canvas);
    return blob;
  },
  async shrink({ data, jpeg, channels, width, height, nextWidth, nextHeight, quality }) {
    let source: ImageBitmap | OffscreenCanvas;
    if (jpeg) {
      source = await createImageBitmap(new Blob([data], { type: 'image/jpeg' }));
      if (source.width !== width || source.height !== height) throw new Error('Another size than the PDF says');
    } else {
      const raw = canvasOf(width, height);
      const pixels = raw.context.createImageData(width, height);
      rgbaOf(data, channels, pixels.data);
      raw.context.putImageData(pixels, 0, 0);
      source = raw.canvas;
    }
    const { canvas, context } = canvasOf(nextWidth, nextHeight);
    // The default smoothing breaks thin strokes when a scan shrinks by more than half.
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, 0, 0, nextWidth, nextHeight);
    if ('close' in source) source.close(); else release(source);
    const bytes = await bytesOf(await canvas.convertToBlob({ type: 'image/jpeg', quality }));
    release(canvas);
    return bytes;
  },
  async inks({ withText, withoutText, boxes, quality }) {
    const read = (picture: ImageBitmap) => {
      const drawn = canvasOf(picture.width, picture.height, { willReadFrequently: true });
      drawn.context.drawImage(picture, 0, 0);
      picture.close();
      return drawn;
    };
    const inked = read(withText);
    const bare = read(withoutText);
    let colours: string[] = [];
    if (boxes.length) {
      const [inkedPixels, barePixels] = [inked, bare].map(({ canvas, context }) => context.getImageData(0, 0, canvas.width, canvas.height));
      colours = boxes.map((box) => inkColour(inkedPixels, barePixels, box));
    }
    release(inked.canvas);
    const picture = await bytesOf(await bare.canvas.convertToBlob({ type: 'image/jpeg', quality }));
    release(bare.canvas);
    return { colours, picture };
  },
  async png({ data }) {
    const { width, height, rgbChannel, alphaChannel } = PNG.load(new Uint8Array(data));
    const [colours, alpha] = await Promise.all([packed(rgbChannel), alphaChannel ? packed(alphaChannel) : null]);
    return { width, height, colours, alpha };
  },
};

/** The bytes in a result, handed over instead of copied. */
const buffersOf = (result: PixelResults[keyof PixelResults]) => (result instanceof Blob ? [] : result instanceof Uint8Array ? [result] : Object.values(result))
  .flatMap((value) => (value instanceof Uint8Array ? [value.buffer as ArrayBuffer] : []));

scope.onmessage = async ({ data: { id, job } }) => {
  try {
    const result = await (jobs[job.kind] as (job: PixelJob) => Promise<PixelResults[keyof PixelResults]>)(job);
    scope.postMessage({ id, result }, buffersOf(result));
  } catch (error) {
    scope.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
