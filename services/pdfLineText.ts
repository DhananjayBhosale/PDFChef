import { PDFDocument, PDFFont, PDFPage, StandardFonts, degrees, type Color } from 'pdf-lib';
import { LocalizedError } from './i18n/errors.ts';
import type { TranslationKey } from './i18n/core.ts';
import {
  DevanagariPdfWriter,
  canShapeDevanagari,
  hasDevanagari,
  loadDevanagariFonts,
  measureDevanagariText,
  type DevanagariFontId,
} from './pdfDevanagari.ts';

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
 * The PDF standard fonts have no codes for Devanagari, so Hindi or Marathi text there could not be
 * saved at all (16 Dec 2026 review: "if you use any language other than English, the file is not
 * saved"). A line with Devanagari is shaped with a bundled face and written as real text, as Edit
 * PDF does; every other line keeps the standard font. `unshapable` is the tool's own message for a
 * line the bundled face cannot draw, such as one that mixes in emoji.
 */
export const createLineTextFont = async (
  pdfDoc: PDFDocument,
  texts: readonly string[],
  standard: StandardFonts,
  devanagariFont: DevanagariFontId,
  unshapable: TranslationKey,
): Promise<LineTextFont> => {
  const devanagari = texts.filter(hasDevanagari);
  if (devanagari.length > 0) {
    await loadDevanagariFonts();
    if (devanagari.some((text) => !canShapeDevanagari(text, devanagariFont))) throw new LocalizedError(unshapable);
  }
  const writer = devanagari.length > 0 ? new DevanagariPdfWriter(pdfDoc) : null;
  const font: PDFFont | null = writer && devanagari.length === texts.length ? null : await pdfDoc.embedFont(standard);
  // With no standard font embedded, every line goes to the bundled face, which also has Latin.
  const shaped = (text: string) => writer !== null && (font === null || hasDevanagari(text));
  const measure = (text: string, size: number) => (shaped(text)
    ? measureDevanagariText(text, devanagariFont, size)
    : font!.widthOfTextAtSize(text, size));

  return {
    measure,
    async draw(page, text, { x, y, size, color, rotation, opacity }) {
      if (shaped(text)) {
        await writer!.drawLine(page, [{ text, fontId: devanagariFont, x, y, width: measure(text, size) }], size, color, rotation, opacity);
        return;
      }
      page.drawText(text, { x, y, size, font: font!, color, opacity, rotate: degrees(rotation) });
    },
    finish: () => writer?.finish(),
  };
};
