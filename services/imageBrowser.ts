import { LocalizedError } from './i18n/errors.ts';
import {
  IMAGE_HEADER_BYTES,
  type ImageDimensions,
  ImageOpenError,
  isHeifFamily,
  nativeImageDecoder,
  problemAfterFailedDecode,
  problemBeforeDecode,
  readImageDimensions,
} from './imageIntake.ts';
import { photoPixelCap, planImageNormalization } from './imageNormalization.ts';
import { jpegExifOrientation } from './jpegOrientation.ts';
import { canvasToBlob } from './pdfShared';

export interface PreparedPdfImageAsset {
  file: File;
  previewUrl: string;
  aspectRatio: number;
}

export interface ImageNormalizationOptions {
  rotation?: number;
  /** A smaller cap for pictures that only ever print small. */
  maxPixels?: number;
  /** Also make a small copy for an on-screen thumbnail, so the list never decodes full photos. */
  previewMaxPixels?: number;
}

/** A decoded picture, upright, ready to draw; `release` frees what decoding held. */
interface DecodedImage {
  source: CanvasImageSource;
  /** Its size as shown, after any EXIF turn. */
  width: number;
  height: number;
  release: () => void;
}

type LoadedImage = { image: HTMLImageElement; url: string };

/** The web view's own decode; null when it cannot read the picture. */
const decodeImageElement = (picture: Blob): Promise<LoadedImage | null> => new Promise((resolve) => {
  const url = URL.createObjectURL(picture);
  const image = new Image();
  image.onload = () => resolve({ image, url });
  image.onerror = () => {
    URL.revokeObjectURL(url);
    resolve(null);
  };
  image.src = url;
});

const fromElement = ({ image, url }: LoadedImage): DecodedImage => ({
  source: image,
  width: image.naturalWidth,
  height: image.naturalHeight,
  release: () => URL.revokeObjectURL(url),
});

/** A HEIC photo the web view cannot read goes to the platform's decoder, which hands back a JPEG. */
const decodeWithPlatform = async (header: Uint8Array, file: File, maxPixels: number): Promise<LoadedImage | null> => {
  const decode = nativeImageDecoder();
  if (!decode || !isHeifFamily(header)) return null;
  let jpeg: Blob;
  try {
    jpeg = await decode(file, maxPixels);
  } catch (error) {
    throw error instanceof ImageOpenError ? error : new ImageOpenError('unreadable');
  }
  const loaded = await decodeImageElement(jpeg);
  if (!loaded) throw new ImageOpenError('unreadable');
  return loaded;
};

/** WebCodecs' still-image decoder (Chromium, so the Android app); not in every TypeScript DOM library yet. */
interface StillImageDecoder {
  decode: () => Promise<{ image: VideoFrame }>;
  close: () => void;
}
type StillImageDecoderClass = new (init: {
  data: ReadableStream<Uint8Array> | BufferSource;
  type: string;
  desiredWidth?: number;
  desiredHeight?: number;
  preferAnimation?: boolean;
}) => StillImageDecoder;

/**
 * A camera photo far over the cap is decoded at a half, a quarter or an eighth of its size
 * straight away (the JPEG decoder's own scaling), never whole. Decoding a 108 MP photo whole held
 * a 430 MB bitmap next to the canvas, which on a phone with little memory was a blank screen or a
 * reload (Play review, Sep 2026: "app lags when I try to insert an image from gallery ... I have
 * to clear cache every time"). The decoded size never drops below the cap's, so nothing is lost.
 * The decoder applies the EXIF turn itself. Null where the browser has no such decoder.
 */
const decodeScaledJpeg = async (file: File, stored: ImageDimensions, maxPixels: number, orientation: number | null): Promise<DecodedImage | null> => {
  const Decoder = (globalThis as { ImageDecoder?: StillImageDecoderClass }).ImageDecoder;
  if (typeof Decoder !== 'function' || typeof file.stream !== 'function') return null;
  const target = planImageNormalization(stored.width, stored.height, 'image/jpeg', maxPixels);
  let scale = 1;
  // A step may land a hair under the cap's size (a 50 MP 8160 x 6120 photo halves to 4080 x 3060,
  // 0.4% under it): that is still the same print quality, and a quarter of the memory.
  const near = 0.97;
  while (scale > 1 / 8 && stored.width * scale / 2 >= target.width * near && stored.height * scale / 2 >= target.height * near) scale /= 2;
  if (scale === 1) return null;
  const turned = orientation !== null && orientation >= 5 && orientation <= 8;
  const width = Math.ceil(stored.width * scale);
  const height = Math.ceil(stored.height * scale);
  let decoder: StillImageDecoder | null = null;
  try {
    decoder = new Decoder({ data: file.stream(), type: 'image/jpeg', desiredWidth: width, desiredHeight: height, preferAnimation: false });
    const { image } = await decoder.decode();
    const shownWidth = turned ? height : width;
    const shownHeight = turned ? width : height;
    // A decoder that ignored the size or the turn: the ordinary path, never a wrong shape.
    if (Math.abs(image.displayWidth - shownWidth) > 2 || Math.abs(image.displayHeight - shownHeight) > 2) {
      image.close();
      return null;
    }
    return { source: image, width: image.displayWidth, height: image.displayHeight, release: () => image.close() };
  } catch {
    return null;
  } finally {
    decoder?.close();
  }
};

const loadDecodedImage = async (file: File, maxPixels: number): Promise<DecodedImage> => {
  const header = new Uint8Array(await file.slice(0, IMAGE_HEADER_BYTES).arrayBuffer());
  const size = readImageDimensions(header);
  const refused = problemBeforeDecode(size);
  if (refused) throw new ImageOpenError(refused);
  const isJpeg = header[0] === 0xff && header[1] === 0xd8;
  if (isJpeg && size && size.width * size.height > maxPixels * 2) {
    const scaled = await decodeScaledJpeg(file, size, maxPixels, jpegExifOrientation(header));
    if (scaled) return scaled;
  }
  const loaded = await decodeImageElement(file) ?? await decodeWithPlatform(header, file, maxPixels);
  if (!loaded) throw new ImageOpenError(problemAfterFailedDecode(size));
  // HEIC, AVIF and the like have no size this reader knows, so the decoder's answer counts too.
  const late = problemBeforeDecode({ width: loaded.image.naturalWidth, height: loaded.image.naturalHeight });
  if (late) {
    URL.revokeObjectURL(loaded.url);
    throw new ImageOpenError(late);
  }
  return fromElement(loaded);
};

/**
 * The picked picture decoded upright and at most `maxPixels`, for callers that draw it themselves
 * (the photo editor). Call `release` when done with it.
 */
export const decodeImageForCanvas = async (file: File, maxPixels: number): Promise<DecodedImage> => {
  const decoded = await loadDecodedImage(file, maxPixels);
  const plan = planImageNormalization(decoded.width, decoded.height, file.type, maxPixels);
  if (plan.width === decoded.width && plan.height === decoded.height) return decoded;
  const canvas = document.createElement('canvas');
  canvas.width = plan.width;
  canvas.height = plan.height;
  const context = canvas.getContext('2d');
  if (!context) {
    decoded.release();
    throw new LocalizedError("image-browser.canvas.context.unavailable.f925e4");
  }
  context.imageSmoothingQuality = 'high';
  context.drawImage(decoded.source, 0, 0, plan.width, plan.height);
  decoded.release();
  return { source: canvas, width: plan.width, height: plan.height, release: () => { canvas.width = 0; canvas.height = 0; } };
};

const normalizeImageAsset = async (file: File, options: ImageNormalizationOptions = {}) => {
  const { rotation = 0, previewMaxPixels } = options;
  const maxPixels = options.maxPixels ?? await photoPixelCap();
  const decoded = await loadDecodedImage(file, maxPixels);
  // The plan decides the pixel size and the encoding; the canvas only ever holds that many pixels.
  const plan = planImageNormalization(decoded.width, decoded.height, file.type, maxPixels);
  const canvas = document.createElement('canvas');
  const normalizedRotation = ((rotation % 360) + 360) % 360;
  const swapsAxes = normalizedRotation === 90 || normalizedRotation === 270;
  canvas.width = swapsAxes ? plan.height : plan.width;
  canvas.height = swapsAxes ? plan.width : plan.height;

  const context = canvas.getContext('2d');
  if (!context) {
    decoded.release();
    throw new LocalizedError("image-browser.canvas.context.unavailable.f925e4");
  }

  try {
    if (plan.fill) {
      context.fillStyle = plan.fill;
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    context.imageSmoothingQuality = 'high';
    context.translate(canvas.width / 2, canvas.height / 2);
    context.rotate(normalizedRotation * Math.PI / 180);
    context.drawImage(decoded.source, -plan.width / 2, -plan.height / 2, plan.width, plan.height);
  } finally {
    decoded.release();
  }

  const { outputType } = plan;
  const width = canvas.width;
  const height = canvas.height;
  const blob = await canvasToBlob(canvas, outputType, plan.quality);
  let preview: Blob | null = null;
  if (previewMaxPixels) {
    const small = planImageNormalization(width, height, outputType, previewMaxPixels);
    const previewCanvas = document.createElement('canvas');
    previewCanvas.width = small.width;
    previewCanvas.height = small.height;
    const previewContext = previewCanvas.getContext('2d');
    if (previewContext) {
      previewContext.imageSmoothingQuality = 'high';
      previewContext.drawImage(canvas, 0, 0, small.width, small.height);
      preview = await canvasToBlob(previewCanvas, outputType, small.quality);
    }
    previewCanvas.width = 0;
    previewCanvas.height = 0;
  }
  canvas.width = 0;
  canvas.height = 0;
  const extension = outputType === 'image/jpeg' ? 'jpg' : 'png';
  const normalized = new File([blob], `${file.name.replace(/\.[^/.]+$/, '')}.${extension}`, { type: outputType });
  return {
    file: normalized,
    preview: preview ?? normalized,
    width,
    height,
  };
};

export const normalizeImageFile = async (file: File, options?: ImageNormalizationOptions): Promise<File> =>
  (await normalizeImageAsset(file, options)).file;

/** The normalized file with its pixel size, for callers that place the picture at its own shape. */
export const normalizeImageFileWithSize = async (file: File, options?: ImageNormalizationOptions) => {
  const { file: normalized, width, height } = await normalizeImageAsset(file, options);
  return { file: normalized, width, height };
};

export const preparePdfImageAsset = async (
  file: File,
  options?: Pick<ImageNormalizationOptions, 'previewMaxPixels'>,
): Promise<PreparedPdfImageAsset> => {
  // Drawing through the browser image decoder normalizes EXIF orientation before pdf-lib sees the pixels.
  // Raw JPEG embedding otherwise displays some phone photos sideways in the exported PDF.
  const normalized = await normalizeImageAsset(file, options);

  return {
    file: normalized.file,
    previewUrl: URL.createObjectURL(normalized.preview),
    aspectRatio: normalized.width / normalized.height,
  };
};

export const rotatePreparedPdfImageAsset = async (file: File, rotation = 90): Promise<PreparedPdfImageAsset> => {
  const normalized = await normalizeImageAsset(file, { rotation });
  return {
    file: normalized.file,
    previewUrl: URL.createObjectURL(normalized.preview),
    aspectRatio: normalized.width / normalized.height,
  };
};

export const getContainedImageSize = (
  aspectRatio: number,
  maxFraction: number,
  pageAspect = 210 / 297,
) => {
  let width = maxFraction;
  let height = (width * pageAspect) / aspectRatio;

  if (height > maxFraction) {
    height = maxFraction;
    width = (height * aspectRatio) / pageAspect;
  }

  return { width, height };
};
