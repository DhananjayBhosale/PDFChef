/**
 * The jobs the pixel workers do (`pixelWorker.ts` runs them, `pixelPool.ts` hands them out). Each is
 * plain pixel work that needs no page: writing a picture, making a PDF's picture smaller, reading
 * the colour of printed words, getting a PNG ready for a PDF.
 */

/** Write a picture file, as `canvas.toBlob` does. */
export interface EncodeJob { kind: 'encode'; picture: ImageBitmap; type: string; quality?: number }

/** One picture of a PDF, drawn smaller and written as a JPEG. */
export interface ShrinkJob {
  kind: 'shrink';
  /** A whole JPEG, or raw samples with 1 or 3 channels. */
  data: Uint8Array;
  jpeg: boolean;
  channels: 1 | 3;
  width: number;
  height: number;
  nextWidth: number;
  nextHeight: number;
  quality: number;
}

export interface InkBox { x: number; y: number; w: number; h: number }
/** The colour of the words in each box, from a page drawn with and without its words, and the second drawing as a JPEG. */
export interface InkJob { kind: 'inks'; withText: ImageBitmap; withoutText: ImageBitmap; boxes: InkBox[]; quality: number }

/** A PNG file's pixels as a PDF keeps them: colours and transparency apart, each packed (zlib). */
export interface PngJob { kind: 'png'; data: ArrayBuffer }

export type PixelJob = EncodeJob | ShrinkJob | InkJob | PngJob;
export interface PixelResults {
  encode: Blob;
  shrink: Uint8Array;
  inks: { colours: string[]; picture: Uint8Array };
  /** `alpha` is null when nothing is see-through. */
  png: { width: number; height: number; colours: Uint8Array; alpha: Uint8Array | null };
}

export type PixelRequest = { id: number; job: PixelJob };
export type PixelReply = { id: number; result: PixelResults[keyof PixelResults] } | { id: number; error: string };

const hex = (value: number) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0').toUpperCase();

/** The colour of the ink that is on the page with text and not without it, inside a box. */
export const inkColour = (withText: ImageData, withoutText: ImageData, box: InkBox) => {
  const { width, height, data: inked } = withText;
  const { data: bare } = withoutText;
  let r = 0; let g = 0; let b = 0; let weight = 0;
  const x0 = Math.max(0, Math.floor(box.x)); const x1 = Math.min(width, Math.ceil(box.x + box.w));
  const y0 = Math.max(0, Math.floor(box.y)); const y1 = Math.min(height, Math.ceil(box.y + box.h));
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const index = (y * width + x) * 4;
      const difference = Math.abs(inked[index] - bare[index]) + Math.abs(inked[index + 1] - bare[index + 1]) + Math.abs(inked[index + 2] - bare[index + 2]);
      if (difference < 90) continue;
      // The glyph's core counts most: edge pixels are blended with the paper.
      const strength = difference / 765;
      r += inked[index] * strength; g += inked[index + 1] * strength; b += inked[index + 2] * strength;
      weight += strength;
    }
  }
  if (weight === 0) return '000000';
  const [cr, cg, cb] = [r / weight, g / weight, b / weight];
  // Near-black anti-aliased text reads as dark grey: call it black.
  return Math.max(cr, cg, cb) < 70 && Math.max(cr, cg, cb) - Math.min(cr, cg, cb) < 25 ? '000000' : `${hex(cr)}${hex(cg)}${hex(cb)}`;
};

/** Raw samples as canvas pixels. */
export const rgbaOf = (samples: Uint8Array, channels: 1 | 3, target: Uint8ClampedArray) => {
  for (let source = 0, to = 0; to < target.length; source += channels, to += 4) {
    target[to] = samples[source];
    target[to + 1] = samples[source + (channels === 3 ? 1 : 0)];
    target[to + 2] = samples[source + (channels === 3 ? 2 : 0)];
    target[to + 3] = 255;
  }
};
