import { decodeImageForCanvas } from './imageBrowser.ts';
import { convertedDimensions, isLossy, keepsOriginal, ORIGINAL_SIZE_MAX_PIXELS, type ImageFormat, type ImageSize } from './imageConvert.ts';
import { canvasToBlob } from './pdfShared';

const encodable = new Map<ImageFormat, boolean>();

/** Whether this browser's canvas can write the format (Safari writes no WebP; it hands back a PNG). */
export const canEncodeImage = (format: ImageFormat): boolean => {
  const known = encodable.get(format);
  if (known !== undefined) return known;
  let result = false;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 2;
    canvas.height = 2;
    result = canvas.toDataURL(format).startsWith(`data:${format}`);
  } catch {
    result = false;
  }
  encodable.set(format, result);
  return result;
};

export interface ConvertedImage {
  blob: Blob;
  width: number;
  height: number;
  /** The picture was kept as it came: the converted copy was no smaller. */
  kept: boolean;
}

export class ImageEncodeError extends Error {
  constructor() {
    super('image-encode-unsupported');
    this.name = 'ImageEncodeError';
  }
}

/** One picture in a new format, quality and size, made on this device. */
export const convertImage = async (
  file: File,
  options: { format: ImageFormat; quality: number; size: ImageSize },
): Promise<ConvertedImage> => {
  const decoded = await decodeImageForCanvas(file, ORIGINAL_SIZE_MAX_PIXELS);
  const target = convertedDimensions(decoded.width, decoded.height, options.size);
  const canvas = document.createElement('canvas');
  canvas.width = target.width;
  canvas.height = target.height;
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new ImageEncodeError();
    // JPG has no transparency: what was clear becomes white, not black.
    if (options.format === 'image/jpeg') {
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    context.imageSmoothingQuality = 'high';
    context.drawImage(decoded.source, 0, 0, target.width, target.height);
    decoded.release();
    const blob = await canvasToBlob(canvas, options.format, isLossy(options.format) ? options.quality / 100 : undefined);
    if (blob.type !== options.format) throw new ImageEncodeError();
    const input = { type: file.type, size: file.size, width: decoded.width, height: decoded.height };
    const output = { type: blob.type, size: blob.size, width: target.width, height: target.height };
    if (keepsOriginal(input, output)) return { blob: file, width: target.width, height: target.height, kept: true };
    return { blob, width: target.width, height: target.height, kept: false };
  } finally {
    decoded.release();
    canvas.width = 0;
    canvas.height = 0;
  }
};
