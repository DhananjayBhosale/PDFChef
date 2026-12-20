import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { legacyPageFonts, measureDevanagariStem, readLegacyBlocks, type LegacyPageFont, type StemFace } from './pdfDevanagariLegacy';
import { createFontFace } from './pdfFontFace';
import {
  applyPageDrawing,
  buildTextBlocks,
  positionTextItems,
  readPageDrawing,
  traceTextItems,
  type PageRule,
  type DrawnGlyph,
  type StrokedTextScale,
  type PdfTextBlock,
  type PositionedTextSource,
} from './pdfTextBlocks';
import { misreadLigaturesInFont } from './pdfLigatureText';
import {
  buildFontDescriptor,
  loadFontkit,
  type PdfFontDescriptor,
} from './pdfFontResolution';
import type { PdfSpaceRect } from './pdfNativeTextPlanning';
import {
  documentRecovery,
  pageDrawsDevanagari,
  pageNeedsRecovery,
  placeDrawnItems,
  recoverDrawnItems,
  recoveryFontFor,
  type RecoveryFont,
} from './pdfDevanagariRecovery';

interface DrawingDetails {
  fonts: Map<string, LegacyPageFont>;
  glyphs?: DrawnGlyph[];
  images?: PageTextBlocks['images'];
}

export interface PageTextBlocks {
  legacyFonts?: Map<string, LegacyPageFont>;
  images?: { left: number; right: number; top: number; bottom: number }[];
  blocks: PdfTextBlock[];
  fonts: Map<string, PdfFontDescriptor>;
  /** False for scanned pages, where the only way to get text is OCR. */
  hasTextLayer: boolean;
  /** Page size in PDF points, matching the scale-1 viewport the blocks are positioned in. */
  pageWidth: number;
  pageHeight: number;
  /**
   * Fonts whose own text map was shown wrong: a Devanagari word read back from the font program
   * and proven by shaping says something else, or a glyph inside a word has no character. Their
   * words that could not be proven are wrong too.
   */
  wrongTextMaps?: Set<string>;
  /**
   * The scales the page's own content strokes text at (fake bold: fill and stroke), each with the
   * font size and text-matrix scale that identify the text drawn at it. When PDFium rewrites a page
   * it moves the CTM's scale into each text matrix but writes the stroke width unchanged, so
   * stroked letters come out 1/scale times bolder: blobs on Microsoft Print to PDF pages, drawn at
   * 0.75 and below. The save scales those widths first. Absent when no stroked text is scaled.
   */
  strokedText?: StrokedTextScale[];
}

/**
 * Unrotated PDF page-space bounds for one text item, derived from its own text matrix. The editor
 * needs these to find the same run again inside the real PDF when it saves.
 */
const sourceRectFromTransform = (
  itemTransform: number[],
  width: number,
  height: number,
): PdfSpaceRect | undefined => {
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = itemTransform || [];
  if (![a, b, c, d, e, f].every(Number.isFinite)) return undefined;

  const advanceLength = Math.hypot(a, b);
  const advanceX = advanceLength > 0 ? (a / advanceLength) * width : width;
  const advanceY = advanceLength > 0 ? (b / advanceLength) * width : 0;
  const riseLength = Math.hypot(c, d);
  const riseHeight = Math.max(1, height || riseLength);
  const riseX = riseLength > 0 ? (c / riseLength) * riseHeight : 0;
  const riseY = riseLength > 0 ? (d / riseLength) * riseHeight : riseHeight;

  const corners = [
    [e, f],
    [e + advanceX, f + advanceY],
    [e + riseX, f + riseY],
    [e + advanceX + riseX, f + advanceY + riseY],
  ];
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);

  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

/**
 * Items whose text map read a ligature as its first letter ("Butterfy" for an fl glyph), with the
 * letters the glyph draws (see pdfLigatureText). The PDF's own reading stays as `sourceText`, which
 * is how the save finds the text object again.
 */
const spellOutLigatures = async (
  items: PositionedTextSource[],
  traces: ReturnType<typeof traceTextItems>,
  drawing: ReturnType<typeof readPageDrawing>,
  fontObject: (fontName: string) => any,
): Promise<PositionedTextSource[]> => {
  const fontNames = new Set(drawing.glyphs.flatMap((glyph) => (glyph.font && /^[a-z]$/i.test(glyph.unicode) ? [glyph.font] : [])));
  if (fontNames.size === 0) return items;
  const fontkit = await loadFontkit();
  if (!fontkit) return items;
  const misread = new Map<string, Map<number, string>>();
  fontNames.forEach((fontName) => {
    const map = misreadLigaturesInFont(fontObject(fontName), (data) => createFontFace(fontkit, data) as any);
    if (map.size) misread.set(fontName, map);
  });
  if (misread.size === 0) return items;
  return items.map((item) => {
    const trace = traces.get(item.itemIndex);
    // Character positions are the PDF.js text's; an item already re-spelt keeps its own.
    if (!trace || trace.rebuilt || trace.respaced) return item;
    let text = '';
    let position = 0;
    trace.characters.forEach(({ start, end, first }) => {
      const glyph = drawing.glyphs[first];
      const expansion = glyph?.font && glyph.code !== undefined ? misread.get(glyph.font)?.get(glyph.code) : undefined;
      text += item.text.slice(position, start) + (expansion && item.text.slice(start, end) === expansion[0] ? expansion : item.text.slice(start, end));
      position = end;
    });
    text += item.text.slice(position);
    return text === item.text ? item : { ...item, text, sourceText: item.sourceText ?? item.text };
  });
};

/**
 * The text items corrected by what the page's drawing operations say about them, with the
 * Devanagari read back from the glyphs where the PDF's own text map is wrong or missing.
 */
const readDrawnItems = async (
  pdfDoc: any,
  page: any,
  operatorList: { fnArray: number[]; argsArray: unknown[] },
  items: PositionedTextSource[],
  viewportTransform: number[],
  details: DrawingDetails,
): Promise<{ items: PositionedTextSource[]; wrongTextMaps?: Set<string>; strokedText?: StrokedTextScale[]; rules?: PageRule[] }> => {
  let drawn = items;
  let strokedText: StrokedTextScale[] | undefined;
  let rules: PageRule[] | undefined;
  try {
    const fontObject = (fontName: string) => {
      try {
        return page.commonObjs.has(fontName) ? page.commonObjs.get(fontName) : undefined;
      } catch {
        return undefined;
      }
    };
    // A Type 3 d1 glyph inherits the text colour. A d0 glyph may paint
    // itself in another colour, so use the rendered glyph for that case.
    const layers = operatorList.fnArray.includes(pdfjsLib.OPS.beginMarkedContentProps)
      ? await pdfDoc.getOptionalContentConfig?.() : undefined;
    const drawing = readPageDrawing(operatorList, pdfjsLib.OPS as unknown as Record<string, number>,
      font => fontObject(font)?.fontMatrix, false, (font, glyph) =>
        fontObject(font)?.charProcOperatorList?.get(glyph)?.fnArray[0] === pdfjsLib.OPS.setCharWidthAndBounds, properties => layers?.isVisible(properties));
    details.fonts = legacyPageFonts(drawing.glyphs, fontObject);
    if (details.fonts.size) {
      details.glyphs = drawing.glyphs;
      const fontkit = await loadFontkit();
      for (const [key, legacy] of details.fonts) {
        const font = fontObject(key);
        // PDF.js remaps the original PDF codes into its own font program.
        const stem = legacy.glyphs.get('k');
        if (legacy.stem || !stem || font?.toUnicode?._map?.[stem.code] !== 'k') continue;
        const code = font.toFontChar?.[stem.code];
        const face = Number.isInteger(code) && createFontFace<StemFace>(fontkit, font.data);
        if (face) legacy.stem = measureDevanagariStem(face, code);
      }
    }
    const scaled = (drawing.strokedText ?? []).filter((entry) => entry.ctmScale > 0 && Math.abs(entry.ctmScale - 1) > 0.005);
    if (scaled.length) strokedText = drawing.strokedText;
    // Compare artwork and horizontal rules in the same viewport as the text.
    const [a, b, c, d, e, f] = viewportTransform;
    if (drawing.images.length) details.images = drawing.images.map(({ rect: [x0, y0, x1, y1] }) => {
      const x = a * x0 + c * y0 + e, y = b * x0 + d * y0 + f;
      const right = a * x1 + c * y1 + e, bottom = b * x1 + d * y1 + f;
      return { left: Math.min(x, right), right: Math.max(x, right), top: Math.min(y, bottom), bottom: Math.max(y, bottom) };
    });
    rules = (drawing.rules ?? []).flatMap((rule) => {
      const [x0, y0] = [a * rule.x0 + c * rule.y + e, b * rule.x0 + d * rule.y + f];
      const [x1, y1] = [a * rule.x1 + c * rule.y + e, b * rule.x1 + d * rule.y + f];
      return Math.abs(y1 - y0) <= 0.5 ? [{ x0: Math.min(x0, x1), x1: Math.max(x0, x1), y: (y0 + y1) / 2 }] : [];
    });
    const traces = traceTextItems(items, drawing);
    drawn = await spellOutLigatures(applyPageDrawing(items, traces, drawing), traces, drawing, fontObject);
    if (!pageNeedsRecovery(drawing.glyphs) || typeof pdfDoc?.getData !== 'function') return { items: drawn, strokedText, rules };
    // Reading the document's font programs costs a parse of the whole file, so only pages that
    // draw Devanagari, or glyphs the PDF gave no character, pay for it.
    const recovery = await documentRecovery(pdfDoc);
    if (!recovery) return { items: drawn, strokedText, rules };
    const fonts = new Map<string, RecoveryFont | null>();
    const fontFor = (fontName: string) => {
      if (!fonts.has(fontName)) {
        const name = fontObject(fontName)?.name;
        fonts.set(fontName, typeof name === 'string'
          ? recoveryFontFor(recovery, name, drawing.glyphs.filter((glyph) => glyph.font === fontName && !glyph.space))
          : null);
      }
      return fonts.get(fontName) ?? null;
    };
    if (!pageDrawsDevanagari(drawing.glyphs, fontFor)) return { items: drawn, strokedText, rules };
    const result = recoverDrawnItems(placeDrawnItems(drawn, traces, drawing.glyphs), traces, drawing.glyphs, fontFor);
    return { items: result.items, wrongTextMaps: result.wrongMaps, strokedText, rules };
  } catch {
    return { items: drawn, strokedText, rules };
  }
};

/**
 * Rebuild a page's paragraphs and collect the fonts they use.
 *
 * Blocks are positioned in scale-1 viewport pixels, which for a PDF is the same as points, so the
 * caller can scale them to whatever zoom the page is displayed at without re-extracting.
 *
 * Every page with text now reads its drawing operations, which also reads its fonts, so
 * `readFonts` no longer changes anything; a page cached by a whole-document scan is complete.
 */
export const getPageTextBlocks = async (
  pdfDoc: any,
  pageIndex: number,
  _options: { readFonts?: boolean } = {},
): Promise<PageTextBlocks> => {
  const page = await pdfDoc.getPage(pageIndex + 1);
  const viewport = page.getViewport({ scale: 1 });
  const textContent = await page.getTextContent({
    includeMarkedContent: false,
    disableNormalization: false,
  });

  const items: PositionedTextSource[] = positionTextItems(
    textContent.items,
    viewport.transform,
    pdfjsLib.Util.transform,
    viewport.scale,
    sourceRectFromTransform,
  );

  const hasTextLayer = items.some((item) => item.text.trim() !== '');
  if (!hasTextLayer) {
    return {
      blocks: [],
      fonts: new Map(),
      hasTextLayer: false,
      pageWidth: viewport.width,
      pageHeight: viewport.height,
    };
  }

  // The page's drawing operations, read for every page with text. They hold what the text layer
  // loses: letter spacing that PDF.js turned into a space after every letter, and text nobody can
  // see (a scan's hidden OCR layer), which a redraw would paint over the picture. Building them
  // also publishes the page's fonts, which PDF.js does only then; with the standard faces loaded
  // from disk that no longer happens as a side effect of rendering in time for this call. It costs
  // a few milliseconds for most pages, more for a page whose pictures must be decoded.
  //
  // Failing at it is survivable and must stay that way. The text stays exactly as PDF.js reported
  // it, and the font descriptors simply stay 'pending', which every caller already reads as "not
  // known yet" rather than "not available". Letting it throw would lose every paragraph on the
  // page instead, leaving a document that looks fine and silently cannot be edited.
  const operatorList = await page.getOperatorList().catch(() => null);
  const details: DrawingDetails = { fonts: new Map() };
  const drawn: { items: PositionedTextSource[]; wrongTextMaps?: Set<string>; strokedText?: StrokedTextScale[]; rules?: PageRule[] } = operatorList
    ? await readDrawnItems(pdfDoc, page, operatorList, items, viewport.transform, details) : { items };

  const blocks = buildTextBlocks(drawn.items, pageIndex, drawn.rules, viewport.width);

  const legacyFonts = details.fonts;
  if (legacyFonts.size) readLegacyBlocks(blocks, legacyFonts, details.glyphs);

  // The embedded font programs only become readable once the page has rendered, and glyph coverage
  // cannot be checked at all until fontkit is present. Both are awaited here so every block in the
  // returned set resolves its typeface consistently.
  await loadFontkit();
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await document.fonts.ready.catch(() => undefined);
  }

  const fonts = new Map<string, PdfFontDescriptor>();
  blocks.forEach((block) => block.lines.forEach((line) => line.runs.forEach((run) => {
    if (!run.fontKey || fonts.has(run.fontKey)) return;
    fonts.set(run.fontKey, buildFontDescriptor(page, run.fontKey, textContent.styles));
  })));

  return {
    blocks,
    fonts,
    hasTextLayer: true,
    ...(legacyFonts.size ? { legacyFonts } : {}),
    ...(details.images ? { images: details.images } : {}),
    pageWidth: viewport.width,
    pageHeight: viewport.height,
    ...(drawn.wrongTextMaps?.size ? { wrongTextMaps: drawn.wrongTextMaps } : {}),
    ...(drawn.strokedText ? { strokedText: drawn.strokedText } : {}),
  };
};

/**
 * Read a page's real fonts and upgrade the descriptors in place.
 *
 * PDF.js publishes a font's program only while it builds a page's drawing operations, so a page
 * that was scanned for its text alone knows nothing about the faces it uses. Asking for the
 * operator list is what makes them appear — measured at 4-25 ms a page against these documents,
 * far short of a full render — and it is only worth doing where the answer would otherwise be a
 * guess: a paragraph about to be redrawn, or one about to be refused.
 */
export const resolvePageFonts = async (
  pdfDoc: any,
  pageIndex: number,
  fonts: Map<string, PdfFontDescriptor>,
): Promise<boolean> => {
  const pending = [...fonts.values()].filter((descriptor) => descriptor.resolution === 'pending');
  if (pending.length === 0) return false;

  const page = await pdfDoc.getPage(pageIndex + 1);
  await page.getOperatorList();
  const styles = (await page.getTextContent()).styles;

  let upgraded = false;
  pending.forEach((descriptor) => {
    const next = buildFontDescriptor(page, descriptor.key, styles);
    if (next.resolution !== 'read') return;
    fonts.set(descriptor.key, next);
    upgraded = true;
  });
  return upgraded;
};
