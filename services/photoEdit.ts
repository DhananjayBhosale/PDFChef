import { LocalizedError } from './i18n/errors.ts';
import { decodeImageForCanvas } from './imageBrowser.ts';
import { photoPixelCap, planImageNormalization } from './imageNormalization.ts';
import { applyPhotoFilter } from './imagePixels.ts';
import { photoEditGeometry, type PhotoEdit } from './photoEditMath.ts';
import { canvasToBlob } from './pdfShared';

/**
 * A photo turned, cut and filtered on this device, through a canvas no larger than the photo cap.
 * The pixels never leave the device.
 */

const drawEdited = (source: CanvasImageSource, width: number, height: number, edit: PhotoEdit) => {
  const geometry = photoEditGeometry(width, height, edit);
  const canvas = document.createElement('canvas');
  canvas.width = geometry.crop.width;
  canvas.height = geometry.crop.height;
  const context = canvas.getContext('2d', { willReadFrequently: edit.filter !== 'original' });
  if (!context) throw new LocalizedError("image-browser.canvas.context.unavailable.f925e4");
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = 'high';
  context.translate(-geometry.crop.x, -geometry.crop.y);
  context.translate(geometry.turnedWidth / 2, geometry.turnedHeight / 2);
  context.rotate(edit.rotation * Math.PI / 180);
  context.drawImage(source, -width / 2, -height / 2, width, height);
  context.setTransform(1, 0, 0, 1, 0, 0);
  if (edit.filter !== 'original') {
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    applyPhotoFilter(pixels.data, canvas.width, canvas.height, edit.filter);
    context.putImageData(pixels, 0, 0);
  }
  return canvas;
};

export interface EditedPhoto {
  file: File;
  /** A small copy for thumbnails. */
  preview: Blob;
  width: number;
  height: number;
}

/** The photo with the edit applied, as a JPEG (or a PNG when the photo was one), plus a thumbnail. */
export const applyPhotoEdit = async (
  file: File,
  edit: PhotoEdit,
  options: { maxPixels?: number; previewMaxPixels?: number } = {},
): Promise<EditedPhoto> => {
  const maxPixels = options.maxPixels ?? await photoPixelCap();
  const decoded = await decodeImageForCanvas(file, maxPixels);
  let canvas: HTMLCanvasElement;
  try {
    canvas = drawEdited(decoded.source, decoded.width, decoded.height, edit);
  } finally {
    decoded.release();
  }
  const outputType = file.type === 'image/png' && edit.filter === 'original' ? 'image/png' : 'image/jpeg';
  const blob = await canvasToBlob(canvas, outputType, outputType === 'image/jpeg' ? 0.92 : undefined);
  const small = planImageNormalization(canvas.width, canvas.height, outputType, options.previewMaxPixels ?? 160_000);
  const thumb = document.createElement('canvas');
  thumb.width = small.width;
  thumb.height = small.height;
  thumb.getContext('2d')?.drawImage(canvas, 0, 0, small.width, small.height);
  const preview = await canvasToBlob(thumb, 'image/jpeg', 0.85);
  const { width, height } = canvas;
  thumb.width = 0;
  thumb.height = 0;
  canvas.width = 0;
  canvas.height = 0;
  const stem = file.name.replace(/\.[^/.]+$/, '');
  return {
    file: new File([blob], `${stem}.${outputType === 'image/png' ? 'png' : 'jpg'}`, { type: outputType, lastModified: Date.now() }),
    preview,
    width,
    height,
  };
};

/**
 * The live preview the editor shows: the whole turned photo with the filter (the frame shows the
 * cut), small enough to redraw at once on a phone.
 */
export const photoEditPreview = async (
  source: CanvasImageSource,
  width: number,
  height: number,
  edit: Pick<PhotoEdit, 'rotation' | 'filter'>,
): Promise<{ url: string; width: number; height: number }> => {
  const canvas = drawEdited(source, width, height, { ...edit, crop: { top: 0, right: 0, bottom: 0, left: 0 } });
  const blob = await canvasToBlob(canvas, 'image/jpeg', 0.85);
  const result = { url: URL.createObjectURL(blob), width: canvas.width, height: canvas.height };
  canvas.width = 0;
  canvas.height = 0;
  return result;
};

/** A small decoded copy of the photo for the editor's preview; `release` when the editor closes. */
export const decodePhotoForPreview = (file: File) => decodeImageForCanvas(file, 1_400_000);
