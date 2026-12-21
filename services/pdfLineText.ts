import { PDFDocument, PDFFont, PDFPage, StandardFonts, degrees, type Color } from 'pdf-lib';
import { LocalizedError } from './i18n/errors.ts';
import type { TranslationKey } from './i18n/core.ts';
import {
  DevanagariPdfWriter,
  canShapeDevanagari,
  devanagariFontsReady,
  loadDevanagariFonts,
  measureDevanagariText,
  type DevanagariFontId,
} from './pdfDevanagari.ts';
import { canDrawText, drawTextAsImage, fontCanEncode, measureDrawnText } from './pdfDrawnText.ts';

export interface LineTextPlacement {
  x: number;
  y: number;
  size: number;
  color: Color;
  /** Degrees, counter-clockwise, about the text's origin. */
  rotation: number;
  opacity?: number;
}

export interface LineTextFont {
  /** The width of `text` at `size` points in the face it is drawn with. */
  measure(text: string, size: number): number;
  draw(page: PDFPage, text: string, at: LineTextPlacement): Promise<void>;
  /** Once, after the last line and before the PDF is saved. */
  finish(): void;
}

/**
 * The font a tool writes its own lines in: a watermark, a header and footer, page numbers.
 *
 * The PDF standard fonts have no codes outside Western European letters, so Hindi, Marathi, Tamil,
 * Arabic, Chinese or a ₹ sign there could not be saved at all (16 Dec 2026 review: "if you use any
 * language other than English, the file is not saved"). A line the standard font can encode keeps
 * it. A line the bundled Devanagari face can shape (Hindi, Marathi, ₹, with Latin) is shaped and
 * written as real text, as Edit PDF does. Any other line is drawn by the phone's own fonts and placed
 * as a picture (pdfDrawnText.ts). `unshapable` is the tool's own message for a line nothing here can
 * draw, which happens only where there is no canvas.
 */
export const createLineTextFont = async (
  pdfDoc: PDFDocument,
  texts: readonly string[],
  standard: StandardFonts,
  devanagariFont: DevanagariFontId,
  unshapable: TranslationKey,
): Promise<LineTextFont> => {
  // Codes and widths come from a scratch copy, so a document whose lines all need another face
  // carries no unused standard font; the real one is embedded on the first line drawn in it.
  const metrics = await (await PDFDocument.create()).embedFont(standard);
  let font: PDFFont | null = null;
  const unencodable = texts.filter((text) => !fontCanEncode(metrics, text));
  if (unencodable.length > 0) await loadDevanagariFonts().catch(() => undefined);
  const kindOf = new Map<string, 'standard' | 'shaped' | 'drawn'>();
  const kind = (text: string) => {
    let value = kindOf.get(text);
    if (!value) {
      value = fontCanEncode(metrics, text) ? 'standard'
        : devanagariFontsReady() && canShapeDevanagari(text, devanagariFont) ? 'shaped' : 'drawn';
      if (value === 'drawn' && !canDrawText()) throw new LocalizedError(unshapable);
      kindOf.set(text, value);
    }
    return value;
  };
  unencodable.forEach(kind);
  const style = { bold: /Bold/.test(standard), family: /Times/.test(standard) ? 'serif' : /Courier/.test(standard) ? 'monospace' : 'sans-serif' };
  let writer: DevanagariPdfWriter | null = null;
  const measure = (text: string, size: number) => {
    const how = kind(text);
    return how === 'standard' ? metrics.widthOfTextAtSize(text, size)
      : how === 'shaped' ? measureDevanagariText(text, devanagariFont, size)
        : measureDrawnText(text, size, style);
  };

  return {
    measure,
    async draw(page, text, { x, y, size, color, rotation, opacity }) {
      const how = kind(text);
      if (how === 'shaped') {
        writer ??= new DevanagariPdfWriter(pdfDoc);
        await writer!.drawLine(page, [{ text, fontId: devanagariFont, x, y, width: measure(text, size) }], size, color, rotation, opacity);
        return;
      }
      if (how === 'drawn') {
        try {
          await drawTextAsImage(page, text, { x, y, size, color, rotation, opacity }, style);
        } catch {
          throw new LocalizedError(unshapable);
        }
        return;
      }
      font ??= await pdfDoc.embedFont(standard);
      page.drawText(text, { x, y, size, font, color, opacity, rotate: degrees(rotation) });
    },
    finish: () => writer?.finish(),
  };
};
