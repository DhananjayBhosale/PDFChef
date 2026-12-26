import {
  PDFDocument,
  PDFRef,
  PDFHexString,
  PDFImage,
  PDFName,
  PDFOperator,
  PDFPage,
  degrees,
  type Color,
  type PDFFont,
} from 'pdf-lib';
import { canvasToBlob } from './pdfShared.ts';
import { embedPng, readPng } from './pictureEmbedding.ts';

/**
 * Text no bundled font can write: Tamil, Bengali, Gujarati, Arabic, Hebrew, Chinese, Japanese,
 * Korean, emoji, or a Devanagari line mixed with any of those.
 *
 * The PDF standard fonts have codes for Western European letters only, and the app bundles faces
 * for Latin, Cyrillic, Greek and Devanagari. Before this, such a line stopped the save ("If you use
 * any language other than English, the file is not saved", 16 Dec 2026 review). The phone's own
 * fonts can draw and shape every one of these scripts, so the line is drawn by the browser, at six
 * pixels per point, and placed as a picture. The words are kept as the picture's ActualText, so
 * readers that honour it (Acrobat) can still copy and search them.
 */

export interface DrawnTextStyle {
  bold?: boolean;
  italic?: boolean;
  /** 'serif', 'monospace' or a CSS font-family list. Sans-serif when absent. */
  family?: string;
}

/** Pixels per PDF point: about 430 dpi, sharp in print and at any zoom a phone allows. */
const SCALE = 6;

let measuringContext: CanvasRenderingContext2D | null | undefined;
const measurer = () => {
  if (measuringContext !== undefined) return measuringContext;
  measuringContext = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  return measuringContext;
};

/** True where this file runs with a DOM canvas (the app), false in Node tests. */
export const canDrawText = () => measurer() !== null;

const familyOf = (style: DrawnTextStyle) => {
  const family = style.family ?? 'sans-serif';
  if (family === 'serif') return '"Noto Serif", "Times New Roman", serif';
  if (family === 'monospace') return '"Noto Sans Mono", "Courier New", monospace';
  if (family === 'sans-serif') return '"Noto Sans", Roboto, "Helvetica Neue", Arial, sans-serif';
  return family;
};

const cssFont = (style: DrawnTextStyle, pixels: number) =>
  `${style.italic ? 'italic ' : ''}${style.bold ? '700' : '400'} ${pixels}px ${familyOf(style)}`;

const RTL = /[֐-ࣿיִ-﷿ﹰ-ﻼ]/u;
const LTR = /[A-Za-zÀ-ɏͰ-ϿЀ-ӿऀ-෿぀-ヿ㐀-鿿가-힯]/u;
/** The direction of the first strong letter, as a paragraph on its own would take it. */
const directionOf = (text: string): CanvasDirection => {
  for (const character of text) {
    if (RTL.test(character)) return 'rtl';
    if (LTR.test(character)) return 'ltr';
  }
  return 'ltr';
};

/** The width of `text` at `size` points, drawn by the browser. */
export const measureDrawnText = (text: string, size: number, style: DrawnTextStyle = {}): number => {
  const context = measurer();
  if (!context) throw new Error('No canvas to draw this text');
  context.font = cssFont(style, 100);
  context.direction = directionOf(text);
  return (context.measureText(text).width / 100) * size;
};

const colourOf = (color: Color) => {
  const value = color as { type?: string; red?: number; green?: number; blue?: number; gray?: number; cyan?: number; magenta?: number; yellow?: number; key?: number };
  const byte = (component: number) => Math.round(Math.max(0, Math.min(1, component)) * 255);
  if (value.red !== undefined) return `rgb(${byte(value.red)},${byte(value.green!)},${byte(value.blue!)})`;
  if (value.gray !== undefined) return `rgb(${byte(value.gray)},${byte(value.gray)},${byte(value.gray)})`;
  if (value.cyan !== undefined) {
    const k = 1 - value.key!;
    return `rgb(${byte((1 - value.cyan) * k)},${byte((1 - value.magenta!) * k)},${byte((1 - value.yellow!) * k)})`;
  }
  return '#000';
};

export interface DrawnTextImage {
  png: Uint8Array<ArrayBuffer>;
  /** Points, at the size asked for. */
  width: number;
  ascent: number;
  descent: number;
}

/** The line rendered on a canvas, as PNG bytes, with its box in points. */
export const renderDrawnText = async (text: string, size: number, color: Color, style: DrawnTextStyle = {}): Promise<DrawnTextImage> => {
  if (typeof document === 'undefined') throw new Error('No canvas to draw this text');
  const pixels = size * SCALE;
  const probe = document.createElement('canvas').getContext('2d')!;
  probe.font = cssFont(style, pixels);
  probe.direction = directionOf(text);
  // Measured as it is drawn, from its left edge: right-to-left text starts at the right by default.
  probe.textAlign = 'left';
  const metrics = probe.measureText(text);
  const ascent = Math.max(metrics.actualBoundingBoxAscent || 0, metrics.fontBoundingBoxAscent || pixels * 0.95);
  const descent = Math.max(metrics.actualBoundingBoxDescent || 0, metrics.fontBoundingBoxDescent || pixels * 0.3);
  const left = Math.max(0, metrics.actualBoundingBoxLeft || 0);
  const width = Math.max(metrics.width, (metrics.actualBoundingBoxRight || 0) + left);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(width + left + 2));
  canvas.height = Math.max(1, Math.ceil(ascent + descent + 2));
  const context = canvas.getContext('2d')!;
  context.font = cssFont(style, pixels);
  context.direction = probe.direction;
  context.textAlign = 'left';
  context.textBaseline = 'alphabetic';
  context.fillStyle = colourOf(color);
  context.fillText(text, left + 1, ascent + 1);
  const png = new Uint8Array(await (await canvasToBlob(canvas, 'image/png')).arrayBuffer());
  const pixelWidth = canvas.width;
  canvas.width = 0;
  canvas.height = 0;
  return {
    png,
    width: pixelWidth / SCALE,
    ascent: (ascent + 1) / SCALE,
    descent: (descent + 1) / SCALE,
  };
};

/** A line drawn before its turn, with its picture on the way into the document's form. */
export interface ReadyDrawing extends DrawnTextImage {
  reading?: ReturnType<typeof readPng>;
}

/** Draws a line ahead of `drawTextAsImage`, so that a text with many of them can have several made at once. */
export const drawAhead = async (text: string, size: number, color: Color): Promise<ReadyDrawing> => {
  const drawn = await renderDrawnText(text, size, color);
  const reading = readPng(drawn.png.buffer);
  await reading;
  return { ...drawn, reading };
};

const actualText = (page: PDFPage, text: string) => PDFOperator.of('BDC' as never, [
  PDFName.of('Span'),
  page.doc.context.obj({ ActualText: PDFHexString.fromText(text) }) as unknown as PDFName,
]);

/**
 * A watermark, header or footer is the same line on every page. Embedding its picture is what takes
 * the time and the room, so a page whose drawing comes out the same as the last one shares it. Every
 * page is still drawn: the browser can draw the first few before the font is in.
 */
const lastDrawing = new WeakMap<PDFDocument, Map<string, { png: Uint8Array; image: Promise<PDFImage> }>>();
const embedOnce = (pdfDoc: PDFDocument, line: string, { png, reading }: ReadyDrawing) => {
  let lines = lastDrawing.get(pdfDoc);
  if (!lines) lastDrawing.set(pdfDoc, lines = new Map());
  let last = lines.get(line);
  if (last?.png.length !== png.length || last.png.some((byte, index) => byte !== png[index])) {
    lines.set(line, last = { png, image: embedPng(pdfDoc, png.buffer, reading) });
  }
  return last.image;
};

/**
 * Draw `text` with its baseline starting at (x, y), turned `rotation` degrees counter-clockwise
 * about that point, as `page.drawText` would place it.
 */
export const drawTextAsImage = async (
  page: PDFPage,
  text: string,
  at: { x: number; y: number; size: number; color: Color; rotation?: number; opacity?: number },
  style: DrawnTextStyle = {},
  ready?: ReadyDrawing,
): Promise<void> => {
  if (!text.trim()) return;
  const drawn: ReadyDrawing = ready ?? await renderDrawnText(text, at.size, at.color, style);
  const image = await embedOnce(page.doc, text, drawn);
  const rotation = ((at.rotation ?? 0) * Math.PI) / 180;
  // The picture's corner sits the descent below the baseline, turned with the line.
  const x = at.x + drawn.descent * Math.sin(rotation);
  const y = at.y - drawn.descent * Math.cos(rotation);
  page.pushOperators(actualText(page, text));
  page.drawImage(image, {
    x, y,
    width: drawn.width,
    height: drawn.ascent + drawn.descent,
    rotate: degrees(at.rotation ?? 0),
    opacity: at.opacity,
  });
  page.pushOperators(PDFOperator.of('EMC' as never));
};

const characterSets = new WeakMap<PDFFont, ReadonlySet<number>>();
/** Every character of `text` (spaces aside) has a code in this standard or embedded font. */
export const fontCanEncode = (font: PDFFont, text: string): boolean => {
  let set = characterSets.get(font);
  if (!set) {
    set = new Set(font.getCharacterSet());
    characterSets.set(font, set);
  }
  for (const character of text) {
    if (/\s/u.test(character)) continue;
    if (!set.has(character.codePointAt(0)!)) return false;
  }
  return true;
};

/** The blue behind a list box's chosen rows, as pdf-lib draws it. */
const CHOSEN_ROW_COLOR = '0.6 0.757 0.855';

/** Embed the drawn line's picture inside a Form XObject of `width` × `height` points (form fields). */
export const drawnTextAppearance = async (
  pdfDoc: PDFDocument,
  lines: readonly string[],
  box: { width: number; height: number; size: number; color: Color; align: 0 | 1 | 2; multiline: boolean; padding?: number; highlighted?: readonly number[] },
  style: DrawnTextStyle = {},
) => {
  const padding = box.padding ?? 2;
  const lineHeight = box.size * 1.15;
  const resources: Record<string, PDFRef> = {};
  let content = '/Tx BMC q\n';
  let baseline = box.multiline
    ? box.height - padding - box.size
    : (box.height - box.size) / 2 + box.size * 0.22;
  for (const [index, line] of lines.entries()) {
    if (box.highlighted?.includes(index)) {
      content += `q ${CHOSEN_ROW_COLOR} rg 0 ${(baseline - box.size * 0.25).toFixed(3)} ${box.width.toFixed(3)} ${lineHeight.toFixed(3)} re f Q\n`;
    }
    if (line.trim()) {
      const drawn = await renderDrawnText(line, box.size, box.color, style);
      const image = await embedPng(pdfDoc, drawn.png.buffer);
      const key = `Im${index}`;
      resources[key] = image.ref;
      const x = box.align === 1 ? (box.width - drawn.width) / 2 : box.align === 2 ? box.width - padding - drawn.width : padding;
      const height = drawn.ascent + drawn.descent;
      content += `q ${drawn.width.toFixed(3)} 0 0 ${height.toFixed(3)} ${x.toFixed(3)} ${(baseline - drawn.descent).toFixed(3)} cm /${key} Do Q\n`;
    }
    baseline -= lineHeight;
  }
  content += 'Q EMC';
  const stream = pdfDoc.context.flateStream(content, {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, box.width, box.height],
    Resources: { XObject: resources },
  });
  return pdfDoc.context.register(stream);
};
