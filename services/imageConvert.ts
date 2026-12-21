/**
 * Convert image (Play review, 25 Nov 2026: "COMPRESS JPG, JPG TO PNG"): one tool for changing a
 * picture's format, quality and size on this device. Compressing a JPG is this tool with JPG
 * chosen and a lower quality or a smaller size.
 *
 * The arithmetic lives here, free of the DOM, so it is tested in Node; `convertImage` itself runs
 * in the browser through a canvas.
 */

export type ImageFormat = 'image/jpeg' | 'image/png' | 'image/webp';
export type ImageSize = 'original' | 2560 | 1600 | 1024;

export const IMAGE_FORMATS: readonly ImageFormat[] = ['image/jpeg', 'image/png', 'image/webp'];
export const IMAGE_SIZES: readonly ImageSize[] = ['original', 2560, 1600, 1024];
export const IMAGE_FORMAT_LABEL: Readonly<Record<ImageFormat, string>> = { 'image/jpeg': 'JPG', 'image/png': 'PNG', 'image/webp': 'WebP' };
export const IMAGE_FORMAT_EXTENSION: Readonly<Record<ImageFormat, string>> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/**
 * "Original size" is the picture's own size up to 40 MP. Past that (a 108 MP camera mode) it is
 * brought down to 40 MP, which no phone screen or print shows the difference of, rather than a
 * canvas a phone cannot hold.
 */
export const ORIGINAL_SIZE_MAX_PIXELS = 40_000_000;

export const MIN_IMAGE_QUALITY = 10;
export const DEFAULT_IMAGE_QUALITY = 80;

export const isLossy = (format: ImageFormat) => format !== 'image/png';

export const isImageFormat = (value: unknown): value is ImageFormat =>
  typeof value === 'string' && (IMAGE_FORMATS as readonly string[]).includes(value);

export const isImageSize = (value: unknown): value is ImageSize =>
  (IMAGE_SIZES as readonly unknown[]).includes(value);

/** The output size for a picture shown at `width` x `height`: its long edge at most `size`, never larger. */
export const convertedDimensions = (width: number, height: number, size: ImageSize) => {
  const longEdge = Math.max(width, height);
  let scale = size === 'original' ? 1 : Math.min(1, size / longEdge);
  if (width * height * scale * scale > ORIGINAL_SIZE_MAX_PIXELS) scale = Math.sqrt(ORIGINAL_SIZE_MAX_PIXELS / (width * height));
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  };
};

/** "Holiday.HEIC" as a PNG is "Holiday.png"; names already taken get " (2)", " (3)". */
export const convertedName = (name: string, format: ImageFormat, taken: Set<string>): string => {
  const stem = name.replace(/\.[^./\\]*$/u, '').trim() || 'image';
  const extension = IMAGE_FORMAT_EXTENSION[format];
  let candidate = `${stem}.${extension}`;
  for (let copy = 2; taken.has(candidate.toLowerCase()); copy += 1) candidate = `${stem} (${copy}).${extension}`;
  taken.add(candidate.toLowerCase());
  return candidate;
};

/**
 * Whether the converted copy is worth keeping over the picture as it came: a "compressed" copy
 * that came out larger, in the same format and size, is not. The picture is then kept as it was.
 */
export const keepsOriginal = (
  input: { type: string; size: number; width: number; height: number },
  output: { type: string; size: number; width: number; height: number },
) => input.type === output.type && input.width === output.width && input.height === output.height && output.size >= input.size;
