import { PDFDocument, rgb } from 'pdf-lib';
import { decodeImageForCanvas } from './imageBrowser.ts';
import { fitInside } from './imagePixels.ts';
import { ID_CARD_MM, idCardLayout, type IdCardPaper } from './photoEditMath.ts';
import { canvasToBlob } from './pdfShared';

/**
 * The front and back of an identity card on one page, each at real card size (85.6 x 54 mm), for
 * printing a copy (Play review, 4 Dec 2026: "id card Front and back option should be there").
 * Built on this device; the photos are never uploaded.
 */

/** 300 dpi at card size: as sharp as a home printer prints, and small. */
const CARD_DPI = 300;
const CARD_PX = {
  width: Math.round(ID_CARD_MM.width / 25.4 * CARD_DPI),
  height: Math.round(ID_CARD_MM.height / 25.4 * CARD_DPI),
};

/**
 * The photo filled into the card's shape: the photo keeps its own shape, and whatever is beyond
 * the card's shape is cut evenly from both sides, never stretched. The editor's crop decides what
 * that is; a photo cropped to the card fills it exactly.
 */
export const cardImage = async (photo: File): Promise<Blob> => {
  const decoded = await decodeImageForCanvas(photo, CARD_PX.width * CARD_PX.height * 4);
  const canvas = document.createElement('canvas');
  canvas.width = CARD_PX.width;
  canvas.height = CARD_PX.height;
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('canvas-unavailable');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = 'high';
    const fit = fitInside(decoded.width, decoded.height, canvas.width, canvas.height, 'cover');
    context.drawImage(decoded.source, fit.x, fit.y, fit.width, fit.height);
    return await canvasToBlob(canvas, 'image/jpeg', 0.92);
  } finally {
    decoded.release();
    canvas.width = 0;
    canvas.height = 0;
  }
};

export const createIdCardPdf = async (front: File, back: File, paper: IdCardPaper): Promise<Uint8Array> => {
  const layout = idCardLayout(paper);
  const pdf = await PDFDocument.create();
  pdf.setProducer('PDF Chef');
  pdf.setCreator('PDF Chef');
  const page = pdf.addPage([layout.page.width, layout.page.height]);
  for (const [photo, slot] of [[front, layout.front], [back, layout.back]] as const) {
    const image = await pdf.embedJpg(new Uint8Array(await (await cardImage(photo)).arrayBuffer()));
    page.drawImage(image, slot);
    // A hairline on the card's edge to cut along.
    page.drawRectangle({ ...slot, borderColor: rgb(0.7, 0.7, 0.7), borderWidth: 0.35 });
  }
  return pdf.save();
};
