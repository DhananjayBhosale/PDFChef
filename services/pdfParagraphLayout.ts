import { StandardFontEmbedder, StandardFonts } from 'pdf-lib';
import type { ParagraphFace } from './pdfDocument';
import type { PdfTextBlock } from './pdfTextBlocks';
import { substituteForStandardFont } from './pdfFontResolution.ts';
import { measureEmbeddedText, type EmbeddedPdfFontId } from './pdfEmbeddedFonts.ts';

type StandardParagraphFace = { family: string; bold?: boolean; italic?: boolean; embeddedFontId?: EmbeddedPdfFontId; tracking?: number; hScale?: number };
type ParagraphStandardFontKey = Exclude<keyof typeof StandardFonts, 'Symbol' | 'ZapfDingbats'>;

/** The redraw preview and PDF writer must choose the same face, including its style. */
export const paragraphStandardFontKey = (face: StandardParagraphFace): ParagraphStandardFontKey =>
  face.family === 'TimesRoman'
    ? face.bold && face.italic ? 'TimesRomanBoldItalic' : face.bold ? 'TimesRomanBold' : face.italic ? 'TimesRomanItalic' : 'TimesRoman'
    : face.family === 'Courier'
      ? face.bold && face.italic ? 'CourierBoldOblique' : face.bold ? 'CourierBold' : face.italic ? 'CourierOblique' : 'Courier'
      : face.bold && face.italic ? 'HelveticaBoldOblique' : face.bold ? 'HelveticaBold' : face.italic ? 'HelveticaOblique' : 'Helvetica';

/** Treat every platform line separator the same before wrapping, measuring, and exporting. */
export const normalizeParagraphLineBreaks = (text: string) => text.replace(/\r\n?|[\u2028\u2029]/g, '\n');

const exportText = (text: string) => normalizeParagraphLineBreaks(substituteForStandardFont(text).text)
  // Lines are split before layout. If a separator reaches one piece, keep export safe and visible.
  .replace(/\n/g, ' ')
  .replace(/\t/g, '    ');

const metricFaces = new Map<ParagraphStandardFontKey, { font: StandardFontEmbedder; widths: Map<string, number> }>();

/**
 * Use the PDF writer's actual advances, independently of browser or embedded preview fonts.
 * An unsupported character throws so the caller can report that it cannot export this text;
 * guessing an advance would produce a preview that cannot be reproduced in the PDF.
 */
export const measureParagraphText = (text: string, face: StandardParagraphFace, fontSize: number): number => {
  // The PDF adds character spacing after every character drawn, spaces and the last one included.
  const tracking = face.tracking ? face.tracking * fontSize * [...text.replace(/\t/g, '    ')].length : 0;
  // Horizontal scaling (Tz) scales every advance, the character spacing included.
  const scale = face.hScale ?? 1;
  if (face.embeddedFontId) return (measureEmbeddedText(text, face.embeddedFontId, fontSize) + tracking) * scale;
  const key = paragraphStandardFontKey(face);
  let metricFace = metricFaces.get(key);
  if (!metricFace) {
    // pdf-lib exposes equivalent font-name enums from its API and core as distinct TS types.
    const font = StandardFontEmbedder.for(StandardFonts[key] as unknown as Parameters<typeof StandardFontEmbedder.for>[0]);
    metricFace = { font, widths: new Map() };
    metricFaces.set(key, metricFace);
  }
  // A PDF Tj draws the encoded characters without applying kerning pairs.
  let width = 0;
  for (const character of exportText(text)) {
    let advance = metricFace.widths.get(character);
    if (advance === undefined) {
      advance = metricFace.font.widthOfTextAtSize(character, 1000);
      metricFace.widths.set(character, advance);
    }
    width += advance * (fontSize / 1000);
  }
  return (width + tracking) * scale;
};

export interface ParagraphLayoutPiece {
  /** A null stroke marks an explicitly fill-only part of a mixed-weight line. */
  sourceStroke?: number | null;
  strokeStyle?: import('./pdfTextBlocks').TextStroke;
  text: string;
  face: ParagraphFace;
  fontSize: number;
  /** The stretch's own colour, where the paragraph mixes colours. */
  color?: string;
  x: number;
  /** Baseline measured down from the top of the paragraph. */
  y: number;
  width: number;
  lineIndex: number;
}

/** Keep existing rows at their PDF origins; only explicit newline edits change the row model. */
export const paragraphLineOrigins = (block: PdfTextBlock, lineCount: number, fontSize: number) => {
  const scale = fontSize / block.fontSize;
  const u0 = Math.min(...block.lines.map(line => line.u0));
  return Array.from({ length: lineCount }, (_, index) => {
    if (lineCount === block.lines.length) {
      const line = block.lines[index];
      return { x: line.u0 - u0, y: (block.ascent + line.v - block.lines[0].v) * scale };
    }
    return {
      x: block.align === 'center' || block.align === 'right'
        ? undefined : block.padLeft + (index === 0 ? block.textIndent : 0),
      y: block.ascent * scale + index * Math.max(fontSize, block.leading * scale),
    };
  });
};

/** Place explicit lines once, for both the rendered preview and PDF drawing. Never soft-wrap. */
export const layoutParagraphLines = (
  lines: Array<Array<{ text: string; face: ParagraphFace; fontSize?: number; color?: string }>>,
  { width, fontSize, lineHeight, align, lineOrigins, measure = measureParagraphText, normalizeText }: {
    width: number;
    fontSize: number;
    lineHeight: number;
    align: 'left' | 'center' | 'right' | 'justify';
    lineOrigins?: Array<{ x?: number; y: number }>;
    measure?: (text: string, face: ParagraphFace, fontSize: number) => number;
    normalizeText?: (text: string, face: ParagraphFace) => string;
  },
): ParagraphLayoutPiece[] => {
  const positioned: ParagraphLayoutPiece[] = [];
  lines.forEach((line, lineIndex) => {
    const pieces = line.map((piece) => ({ ...piece, fontSize: piece.fontSize ?? fontSize,
      text: normalizeText ? normalizeText(piece.text, piece.face)
        : piece.face.embeddedFontId ? normalizeParagraphLineBreaks(piece.text).replace(/\n/g, ' ').replace(/\t/g, '    ')
        : exportText(piece.text),
    }));
    if (!pieces.some((piece) => piece.text.trim())) return;
    const origin = lineOrigins?.[lineIndex];
    const y = origin?.y ?? fontSize + lineIndex * lineHeight;

    // A style boundary inside a word is not a word gap. Keep those fragments adjacent and
    // distribute justification only over actual interior whitespace, even across run boundaries.
    if (align === 'justify' && lineIndex < lines.length - 1) {
      const tokens: Array<{ blank: boolean; pieces: typeof pieces }> = [];
      pieces.forEach((piece) => piece.text.split(/(\s+)/).filter(Boolean).forEach((text) => {
        const blank = /^\s+$/.test(text);
        const previous = tokens[tokens.length - 1];
        if (previous?.blank === blank) previous.pieces.push({ ...piece, text });
        else tokens.push({ blank, pieces: [{ ...piece, text }] });
      }));
      const gaps = tokens.filter((token, index) => token.blank && index > 0 && index < tokens.length - 1).length;
      if (gaps > 0) {
        const naturalWidth = tokens.reduce((total, token) => total + token.pieces.reduce(
          (tokenWidth, piece) => tokenWidth + measure(piece.text, piece.face, piece.fontSize), 0,
        ), 0);
        const extraGap = Math.max(0, width - (origin?.x ?? 0) - naturalWidth) / gaps;
        let x = origin?.x ?? 0;
        tokens.forEach((token, index) => {
          token.pieces.forEach((piece) => {
            const pieceWidth = measure(piece.text, piece.face, piece.fontSize);
            positioned.push({ ...piece, x, y, width: pieceWidth, lineIndex });
            x += pieceWidth;
          });
          if (token.blank && index > 0 && index < tokens.length - 1) x += extraGap;
        });
        return;
      }
    }

    const measured = pieces.map((piece) => ({ ...piece, width: measure(piece.text, piece.face, piece.fontSize) }));
    const lineWidth = measured.reduce((total, piece) => total + piece.width, 0);
    let x = origin?.x ?? (align === 'right'
      ? Math.max(0, width - lineWidth)
      : align === 'center' ? Math.max(0, (width - lineWidth) / 2) : 0);
    measured.forEach((piece) => {
      if (piece.text) positioned.push({ ...piece, x, y, lineIndex });
      x += piece.width;
    });
  });
  return positioned;
};
