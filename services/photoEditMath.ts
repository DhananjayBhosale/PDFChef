import type { PhotoFilter } from './imagePixels.ts';

/**
 * What the photo editor changes about one photo: a quarter turn, the edges cut off, and a filter.
 * The margins are percents of the turned photo's width (left, right) and height (top, bottom), as
 * in the Crop tool's frame, so the same frame component draws them.
 */
export interface PhotoEdit {
  rotation: 0 | 90 | 180 | 270;
  crop: { top: number; right: number; bottom: number; left: number };
  filter: PhotoFilter;
}

export const NO_PHOTO_EDIT: PhotoEdit = Object.freeze({
  rotation: 0,
  crop: Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 }),
  filter: 'original',
}) as PhotoEdit;

/** The furthest an edge of the photo frame comes in: at least a tenth of the photo always stays. */
export const PHOTO_CROP_MAX = 45;

export const isPhotoEditNeutral = (edit: PhotoEdit | null | undefined): boolean =>
  !edit || (edit.rotation === 0 && edit.filter === 'original'
    && edit.crop.top === 0 && edit.crop.right === 0 && edit.crop.bottom === 0 && edit.crop.left === 0);

export const normalizeRotation = (degrees: number): PhotoEdit['rotation'] =>
  ((((Math.round(degrees / 90) * 90) % 360) + 360) % 360) as PhotoEdit['rotation'];

/**
 * A quarter turn takes the frame with it: after turning right, what was cut off the left is now
 * cut off the top.
 */
export const turnPhotoEdit = (edit: PhotoEdit, direction: 'left' | 'right'): PhotoEdit => {
  const { top, right, bottom, left } = edit.crop;
  return {
    ...edit,
    rotation: normalizeRotation(edit.rotation + (direction === 'right' ? 90 : -90)),
    crop: direction === 'right'
      ? { top: left, right: top, bottom: right, left: bottom }
      : { top: right, right: bottom, bottom: left, left: top },
  };
};

export interface PhotoEditGeometry {
  /** The photo's size after the turn. */
  turnedWidth: number;
  turnedHeight: number;
  /** The part kept, in the turned photo's pixels; whole pixels, at least 1 x 1. */
  crop: { x: number; y: number; width: number; height: number };
}

/** Where the kept part of a `width` x `height` photo lies once it is turned and cut. */
export const photoEditGeometry = (width: number, height: number, edit: PhotoEdit): PhotoEditGeometry => {
  const turns = edit.rotation === 90 || edit.rotation === 270;
  const turnedWidth = turns ? height : width;
  const turnedHeight = turns ? width : height;
  const clamp = (value: number) => Math.min(PHOTO_CROP_MAX, Math.max(0, Number.isFinite(value) ? value : 0));
  const left = Math.floor(turnedWidth * clamp(edit.crop.left) / 100);
  const right = Math.floor(turnedWidth * clamp(edit.crop.right) / 100);
  const top = Math.floor(turnedHeight * clamp(edit.crop.top) / 100);
  const bottom = Math.floor(turnedHeight * clamp(edit.crop.bottom) / 100);
  return {
    turnedWidth,
    turnedHeight,
    crop: {
      x: left,
      y: top,
      width: Math.max(1, turnedWidth - left - right),
      height: Math.max(1, turnedHeight - top - bottom),
    },
  };
};

/** ID-1, the size of a bank card or most identity cards: 85.6 x 54 mm (ISO/IEC 7810). */
export const ID_CARD_MM = Object.freeze({ width: 85.6, height: 54 });
export const MM_TO_PT = 72 / 25.4;

export type IdCardPaper = 'a4' | 'letter';

export const PAPER_PT: Readonly<Record<IdCardPaper, { width: number; height: number }>> = Object.freeze({
  a4: { width: 595.28, height: 841.89 },
  letter: { width: 612, height: 792 },
});

export interface IdCardSlot {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where the front and the back sit on the page, in PDF points from the bottom-left: each at real
 * card size, one above the other, centred across, with a gap you can cut along, in the upper half
 * so the page can be folded or trimmed.
 */
export const idCardLayout = (paper: IdCardPaper): { page: { width: number; height: number }; front: IdCardSlot; back: IdCardSlot } => {
  const page = PAPER_PT[paper];
  const width = ID_CARD_MM.width * MM_TO_PT;
  const height = ID_CARD_MM.height * MM_TO_PT;
  const gap = 12 * MM_TO_PT;
  const top = 25 * MM_TO_PT;
  const x = (page.width - width) / 2;
  const frontY = page.height - top - height;
  return {
    page,
    front: { x, y: frontY, width, height },
    back: { x, y: frontY - gap - height, width, height },
  };
};
