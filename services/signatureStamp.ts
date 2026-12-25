import { clearSignaturePaper, inkBounds } from './imagePixels.ts';

/**
 * Finishing a signature stamp in the browser: the paper of a photographed signature made clear,
 * and every stamp (drawn, typed or photographed) cut to its ink, so it carries no white box and no
 * empty border onto the page (Play review, 10 Dec 2026: "without any white background or unwanted
 * borders").
 */

export interface SignatureStamp {
  dataUrl: string;
  width: number;
  height: number;
}

const loadImage = (url: string) => new Promise<HTMLImageElement>((resolve, reject) => {
  const image = new Image();
  image.decoding = 'async';
  image.onload = () => resolve(image);
  image.onerror = () => reject(new Error('signature-image-unreadable'));
  image.src = url;
});

/** Room left around the ink, as a share of its larger side: enough that a stroke is never clipped. */
const PAD_SHARE = 0.03;

/** Where the drawing is on the canvas, with its small margin. Null when nothing is drawn. */
export const inkBoxOf = (canvas: HTMLCanvasElement) => {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context || canvas.width === 0 || canvas.height === 0) return null;
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  const rough = inkBounds(pixels.data, canvas.width, canvas.height, 24, 0);
  if (!rough) return null;
  const pad = Math.max(2, Math.round(Math.max(rough.width, rough.height) * PAD_SHARE));
  return inkBounds(pixels.data, canvas.width, canvas.height, 24, pad) ?? rough;
};

/**
 * The canvas cut to what is drawn on it. Null when nothing is (an empty pad, a blank picture).
 * The canvas itself is left as it was.
 */
export const trimCanvasToInk = (canvas: HTMLCanvasElement): SignatureStamp | null => {
  const box = inkBoxOf(canvas);
  if (!box) return null;
  const out = document.createElement('canvas');
  out.width = box.width;
  out.height = box.height;
  out.getContext('2d')?.drawImage(canvas, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height);
  const dataUrl = out.toDataURL('image/png');
  out.width = 0;
  out.height = 0;
  return { dataUrl, width: box.width, height: box.height };
};

/** A data URL's stamp, cut to its ink (a drawn or typed signature, or a PNG that is already clear). */
export const trimStampToInk = async (dataUrl: string): Promise<SignatureStamp | null> => {
  const image = await loadImage(dataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext('2d')?.drawImage(image, 0, 0);
  try {
    return trimCanvasToInk(canvas);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
};

export interface SignaturePhotoOptions {
  /** Make the paper clear (on by default in the Sign tool). Off keeps the picture as it is, uncut. */
  transparent: boolean;
  /** Push the ink toward black, keeping its hue. */
  darken?: boolean;
}

/**
 * A picked signature picture (already upright and at signature size) as a stamp: with its paper
 * made clear and cut to the ink, or, with `transparent` off, exactly as it was.
 */
export const signaturePhotoStamp = async (picture: Blob, options: SignaturePhotoOptions): Promise<SignatureStamp> => {
  const url = URL.createObjectURL(picture);
  const canvas = document.createElement('canvas');
  try {
    const image = await loadImage(url);
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('signature-image-unreadable');
    context.drawImage(image, 0, 0);
    if (!options.transparent) {
      const type = picture.type === 'image/png' ? 'image/png' : 'image/jpeg';
      return { dataUrl: canvas.toDataURL(type, 0.92), width: canvas.width, height: canvas.height };
    }
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    // A picture that is already clear (a PNG signature) keeps its own edges: only cut it.
    let clear = 0;
    for (let at = 3; at < pixels.data.length; at += 4 * 7) if (pixels.data[at] < 250) clear += 1;
    if (clear / (pixels.data.length / (4 * 7)) < 0.05) {
      clearSignaturePaper(pixels.data, canvas.width, canvas.height, { darken: options.darken });
      context.putImageData(pixels, 0, 0);
    }
    const trimmed = trimCanvasToInk(canvas);
    if (!trimmed) throw new Error('signature-image-blank');
    return trimmed;
  } finally {
    URL.revokeObjectURL(url);
    canvas.width = 0;
    canvas.height = 0;
  }
};
