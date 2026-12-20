import 'regenerator-runtime/runtime.js';
import { createFontFace } from './pdfFontFace.ts';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFOperator,
  PDFOperatorNames,
  PDFPage,
  PDFRef,
  PDFFont,
  beginText,
  endText,
  popGraphicsState,
  pushGraphicsState,
  setFillingColor,
  setFontAndSize,
  setGraphicsState,
  setTextMatrix,
  setTextRenderingMode, setLineWidth, setStrokingColor,
  showText,
  type Color,
} from 'pdf-lib';

import {
  embeddedPdfFont,
  matchingEmbeddedPdfFont,
  type EmbeddedPdfFontId,
  type ShapingFace,
} from './pdfEmbeddedFonts.ts';
import { legacyDevanagariFamily, legacyGlyphs, measureDevanagariStem, type LegacyPageFont, type StemFace } from './pdfDevanagariLegacy.ts';
import { layoutBySyllable } from './pdfDevanagariRecovery.ts';
export {
  loadDocumentEmbeddedFonts as loadDocumentDevanagariFonts,
  documentEmbeddedFontsReady as documentDevanagariFontsReady,
} from './pdfEmbeddedFonts.ts';

/** PDF standard fonts cannot encode this script, and Unicode code points alone do not shape it. */
export const hasDevanagari = (text: string) => /[\u0900-\u097f]/u.test(text);

/**
 * Bengali, Gurmukhi, Gujarati, Oriya, Tamil, Telugu, Kannada, Malayalam and Sinhala. Like
 * Devanagari they are drawn with shaped glyphs, but no bundled face or shaper here writes them, so a
 * redraw would print their letters unjoined and a rewrite in place would lose every conjunct.
 */
export const hasUnshapedIndicScript = (text: string) => /[\u0980-\u0dff]/u.test(text);

// A vowel sign, virama, nukta or nasal mark cannot begin a word; the avagraha (U+093D) can.
const WORD_INITIAL_SIGN = /(?<![\u0900-\u097f\u200c\u200d])[\u0900-\u0903\u093a-\u093c\u093e-\u094f\u0951-\u0957\u0962\u0963]/gu;
// Two vowel signs in a row, a vowel sign on an independent vowel, or a vowel sign after a virama.
const IMPOSSIBLE_PAIR = /[\u093e-\u094c][\u093e-\u094c]|[\u0904-\u0914][\u093e-\u094c]|\u094d[\u093e-\u094c]/gu;
// A glyph with no character, or the dotted circle a shaper draws for an orphaned sign.
const NO_CHARACTER = /[\u0000\ufffd\u25cc]/gu;

/**
 * How many times text read back from a PDF breaks Devanagari spelling: signs that start a word,
 * impossible pairs of signs, glyphs with no character. Real writing has none. A PDF whose map from
 * glyphs to characters is wrong has many: Word's PDF export with Mangal, Kokila or Sakal Marathi
 * reads "\u091c\u0932\u0926\u0917\u0924\u0940\u0928\u0947" back as "\u093f\u0932\u0926\u0917\u0924\u0940\u093f\u0947" and "\u0928\u093f\u0915\u093e\u0932" as "\u0935\u093f\u0915\u093e\u0932". Redrawing such a paragraph from that
 * text prints the wrong letters into every word the reader did not touch.
 */
export const devanagariSpellingErrors = (text: string): number => {
  if (!hasDevanagari(text)) return 0;
  return (text.match(WORD_INITIAL_SIGN)?.length ?? 0) + (text.match(IMPOSSIBLE_PAIR)?.length ?? 0)
    + (text.match(NO_CHARACTER)?.length ?? 0);
};

/**
 * The fonts whose Devanagari text on a page cannot be trusted, from the text of every run on it.
 * One stray error in a long page can come from a word split across two runs; a damaged map shows
 * itself again and again, on one word in ten or more.
 *
 * A page is judged as a whole as well as font by font. The program that wrote one damaged map wrote
 * the page's others the same way, and a font with only a line or two on the page can read back as
 * valid spelling while its letters are wrong: a Word-made CBSE circular's bold heading font says
 * "सहभामिता" for "सहभागिता" without breaking a single rule.
 */
export const damagedDevanagariFonts = (runs: Iterable<{ text: string; fontKey: string }>): Set<string> => {
  const byFont = new Map<string, string[]>();
  for (const run of runs) {
    if (!hasDevanagari(run.text)) continue;
    const list = byFont.get(run.fontKey) ?? [];
    list.push(run.text);
    byFont.set(run.fontKey, list);
  }
  const damaged = new Set<string>();
  const looksDamaged = (errors: number, words: number) => errors >= 2 && errors >= words * 0.03;
  let pageErrors = 0;
  let pageWords = 0;
  for (const [fontKey, texts] of byFont) {
    const text = texts.join('\n');
    const errors = devanagariSpellingErrors(text);
    const words = text.match(/[\u0900-\u097f]+/gu)?.length ?? 0;
    pageErrors += errors;
    pageWords += words;
    if (looksDamaged(errors, words)) damaged.add(fontKey);
  }
  if (damaged.size > 0 && looksDamaged(pageErrors, pageWords)) byFont.forEach((_, fontKey) => damaged.add(fontKey));
  return damaged;
};

type BundledFontId = 'MuktaRegular' | 'MuktaBold' | 'MartelRegular' | 'MartelBold';
export type DevanagariFontId = BundledFontId | EmbeddedPdfFontId;

const fontAssets: Record<BundledFontId, { url: string; cssFamily: string }> = {
  MuktaRegular: { url: new URL('../assets/fonts/pdf-edit/Mukta-Regular.ttf', import.meta.url).href, cssFamily: 'PDF Chef Mukta Regular' },
  MuktaBold: { url: new URL('../assets/fonts/pdf-edit/Mukta-Bold.ttf', import.meta.url).href, cssFamily: 'PDF Chef Mukta Bold' },
  MartelRegular: { url: new URL('../assets/fonts/pdf-edit/Martel-Regular.ttf', import.meta.url).href, cssFamily: 'PDF Chef Martel Regular' },
  MartelBold: { url: new URL('../assets/fonts/pdf-edit/Martel-Bold.ttf', import.meta.url).href, cssFamily: 'PDF Chef Martel Bold' },
};

interface LoadedFont {
  bytes: Uint8Array;
  face: ShapingFace;
  cssFamily: string;
  stem?: LegacyPageFont['stem'];
}

const loadedFonts = new Map<DevanagariFontId, LoadedFont>();
let loadingFonts: Promise<void> | null = null;

/** The face a Devanagari watermark is drawn in, on the page and in the live preview. */
// Kept with the other watermark settings, so a screen can name it without loading pdf-lib.
export { WATERMARK_DEVANAGARI_FONT } from './androidParity.ts';

export const devanagariFontId = (klass: 'serif' | 'sans-serif' | 'monospace', bold: boolean): DevanagariFontId => (
  klass === 'serif' ? (bold ? 'MartelBold' : 'MartelRegular') : (bold ? 'MuktaBold' : 'MuktaRegular')
);

export const devanagariCssFamily = (id: DevanagariFontId) => `"${(loadedFonts.get(id) ?? embeddedPdfFont(id as EmbeddedPdfFontId))?.cssFamily ?? fontAssets[id as BundledFontId]?.cssFamily}", sans-serif`;

/** Load only when the editor encounters Devanagari; the same TTF drives preview and PDF export. */
export const loadDevanagariFonts = async (
  readBytes: (id: DevanagariFontId, url: string) => Promise<Uint8Array> = async (_id, url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not load Devanagari font (${response.status})`);
    return new Uint8Array(await response.arrayBuffer());
  },
): Promise<void> => {
  if ((Object.keys(fontAssets) as BundledFontId[]).every((id) => loadedFonts.has(id))) return;
  if (loadingFonts) return loadingFonts;
  loadingFonts = (async () => {
    const module = await import('@pdf-lib/fontkit');
    const fontkit = (module as any).default ?? module;
    await Promise.all((Object.entries(fontAssets) as Array<[BundledFontId, typeof fontAssets[BundledFontId]]>).map(async ([id, asset]) => {
      if (loadedFonts.has(id)) return;
      const bytes = await readBytes(id, asset.url);
      const face = createFontFace<ShapingFace & StemFace>(fontkit, bytes);
      if (!face || !face.unitsPerEm || !face.numGlyphs || !face.hasGlyphForCodePoint(0x0915)) throw new Error(`Invalid Devanagari font: ${id}`);
      if (typeof document !== 'undefined' && typeof FontFace !== 'undefined') {
        const browserFace = new FontFace(asset.cssFamily, bytes.slice().buffer);
        await browserFace.load();
        document.fonts.add(browserFace);
      }
      loadedFonts.set(id, { bytes, face, cssFamily: asset.cssFamily, stem: measureDevanagariStem(face, 0x93e) });
    }));
  })().finally(() => { loadingFonts = null; });
  return loadingFonts;
};

export const devanagariFontsReady = () => (Object.keys(fontAssets) as BundledFontId[]).every((id) => loadedFonts.has(id));
/** Reuse the document's font when it can shape the entire replacement. */
export const matchingDevanagariFont = (
  file: File | undefined, psName: string | undefined, text: string,
): EmbeddedPdfFontId | null => {
  if (psName && legacyDevanagariFamily(psName)) return null;
  const id = matchingEmbeddedPdfFont(file, psName, text);
  // This positioned writer uses CIDToGIDMap, which is defined only for TrueType CID fonts.
  return id && !embeddedPdfFont(id)?.face.cff ? id : null;
};

export function legacyFallbackBold(legacy: LegacyPageFont, bold: boolean) {
  const target = legacy.stem?.weight;
  const regular = loadedFonts.get('MuktaRegular')?.stem?.weight;
  const heavy = loadedFonts.get('MuktaBold')?.stem?.weight;
  return target && regular && heavy ? Math.abs(target - heavy) < Math.abs(target - regular) : bold;
}

export function fallbackSize(size: number, id: DevanagariFontId, legacy?: LegacyPageFont) {
  const height = loadedFonts.get(id)?.stem?.height;
  return height && legacy?.stem ? size * legacy.stem.height / height : size;
}

export const selectDevanagariFont = (
  file: File | undefined, psName: string | undefined, text: string,
  klass: 'serif' | 'sans-serif' | 'monospace', bold: boolean, preserveOriginal = true,
): DevanagariFontId => {
  const original = preserveOriginal ? matchingDevanagariFont(file, psName, text) : null;
  if (original) return original;
  const preferred = devanagariFontId(klass, bold);
  if (canShapeDevanagari(text, preferred)) return preferred;
  const alternate = devanagariFontId(klass === 'serif' ? 'sans-serif' : 'serif', bold);
  return canShapeDevanagari(text, alternate) ? alternate : preferred;
};

const fontFor = (id: DevanagariFontId): LoadedFont => {
  const font = loadedFonts.get(id) ?? embeddedPdfFont(id as EmbeddedPdfFontId);
  if (!font) throw new Error('Devanagari fonts are still loading');
  return font;
};

/** Code point coverage alone is insufficient; the shaped line must produce valid glyphs. */
export const canShapeDevanagari = (text: string, id: DevanagariFontId): boolean => {
  const face = (loadedFonts.get(id) ?? embeddedPdfFont(id as EmbeddedPdfFontId))?.face;
  if (!face) return false;
  try {
    for (const line of text.replace(/\t/g, '    ').split(/\r\n|\r|\n/)) {
      for (const character of line) {
        const codePoint = character.codePointAt(0)!;
        if (/\s/u.test(character) || codePoint === 0x200c || codePoint === 0x200d) continue;
        if (!face.hasGlyphForCodePoint(codePoint)) return false;
      }
      if (layoutBySyllable(face, line).glyphs.some((glyph) => glyph.id === 0 || glyph.id >= face.numGlyphs)) return false;
    }
    return true;
  } catch {
    return false;
  }
};

/**
 * The first character this font cannot draw in `text`, or null when it can shape all of it. A line
 * that has every glyph but still shapes to a missing one names its first non-space character.
 */
export const firstUnshapedDevanagariCharacter = (text: string, id: DevanagariFontId): string | null => {
  if (canShapeDevanagari(text, id)) return null;
  const face = (loadedFonts.get(id) ?? embeddedPdfFont(id as EmbeddedPdfFontId))?.face;
  const characters = [...text];
  const missing = face && characters.find((character) => {
    const codePoint = character.codePointAt(0)!;
    if (/\s/u.test(character) || codePoint === 0x200c || codePoint === 0x200d) return false;
    return !face.hasGlyphForCodePoint(codePoint);
  });
  return missing || characters.find((character) => !/\s/u.test(character)) || null;
};

export const measureDevanagariText = (text: string, id: DevanagariFontId, size: number, legacy?: LegacyPageFont): number => {
  if (legacy) {
    const glyphs = legacyGlyphs(text, legacy);
    if (glyphs) return glyphs.reduce((sum, g) => sum + g.width, 0) * size / 1000;
  }
  const face = fontFor(id).face;
  return layoutBySyllable(face, text.replace(/\t/g, '    ')).positions.reduce((sum, position) => sum + position.xAdvance, 0)
    * fallbackSize(size, id, legacy) / face.unitsPerEm;
};

const utf16Hex = (text: string) => Array.from({ length: text.length }, (_, index) =>
  text.charCodeAt(index).toString(16).padStart(4, '0')).join('').toUpperCase();

function unicodeMap(entries: string[], bytes: 1 | 2) {
  const sections: string[] = [];
  for (let start = 0; start < entries.length; start += 100) {
    const chunk = entries.slice(start, start + 100);
    sections.push(`${chunk.length} beginbfchar\n${chunk.join('\n')}\nendbfchar`);
  }
  return `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n${bytes === 2 ? '<0000><ffff>' : '<00><ff>'}\nendcodespacerange\n${sections.join('\n')}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
}

interface EmbeddedFont {
  font: PDFFont;
  face: ShapingFace;
  nextCid: number;
  gids: number[];
  unicode: string[];
  widths: number[];
  /** One CID per glyph, text and width, so a repeated line reuses its codes (review F-9). */
  cids: Map<string, number>;
}

// Both the shaped and ordinary writers can draw many pieces at the same opacity.
const alphaStates = new WeakMap<PDFDocument, Map<string, PDFRef>>();
const pageAlphaKeys = new WeakMap<PDFPage, Map<string, PDFName>>();
export function textAlphaKey(page: PDFPage, alpha: number, strokeAlpha = alpha) {
  const pair = `${alpha}/${strokeAlpha}`;
  let keys = pageAlphaKeys.get(page);
  if (!keys) { keys = new Map(); pageAlphaKeys.set(page, keys); }
  let key = keys.get(pair);
  if (!key) {
    let states = alphaStates.get(page.doc);
    if (!states) { states = new Map(); alphaStates.set(page.doc, states); }
    let state = states.get(pair);
    if (!state) {
      state = page.doc.context.register(page.doc.context.obj({ Type: 'ExtGState', ca: alpha, CA: strokeAlpha }));
      states.set(pair, state);
    }
    key = page.node.newExtGState('GS', state);
    keys.set(pair, key);
  }
  return key;
}

export interface ShapedLinePiece {
  text: string;
  fontId: DevanagariFontId;
  legacy?: LegacyPageFont;
  boldStroke?: number;
  italic?: boolean;
  x: number;
  y: number;
  width: number;
  fontSize?: number;
  /** This piece's own colour, where the line mixes colours. */
  color?: Color;
  opacity?: number;
}

/**
 * Draw positioned OpenType glyphs as vector PDF text. A separate invisible logical text run keeps
 * copy, search, and the editor's next import in Unicode order, including pre-base vowel signs.
 * The visible glyphs carry empty ActualText for readers that honor it and soft-hyphen mappings
 * for PDF.js, which currently ignores ActualText. Both readers then see only the logical run.
 */
export class DevanagariPdfWriter {
  private readonly fonts = new Map<DevanagariFontId, EmbeddedFont>();
  private readonly pageKeys = new Map<PDFPage, Map<DevanagariFontId, PDFName>>();
  private readonly document: PDFDocument;
  private readonly legacyKeys = new WeakMap<PDFPage, Map<string, PDFName>>();

  /** Reuse the page's original embedded program and encoding. Only the
   * private copy's text map changes. Search reads the logical line below. */
  private legacyKey(page: PDFPage, font: LegacyPageFont, composite: boolean): PDFName {
    const id = font.name + '/' + composite;
    let keys = this.legacyKeys.get(page);
    if (!keys) { keys = new Map(); this.legacyKeys.set(page, keys); }
    const cached = keys.get(id);
    if (cached) return cached;
    const resources = page.node.Resources()?.lookup(PDFName.of('Font'), PDFDict);
    const candidates = new Map<string, PDFDict>();
    for (const key of resources?.keys() ?? []) {
      const dict = resources!.lookup(key);
      if (!(dict instanceof PDFDict) || dict.lookupMaybe(PDFName.of('BaseFont'), PDFName)?.decodeText() !== font.name) continue;
      if ((String(dict.lookup(PDFName.of('Subtype'))) === '/Type0') !== composite) continue;
      if (composite && String(dict.lookup(PDFName.of('Encoding'))) !== '/Identity-H') continue;
      // A previous edit may already have made a copy. Only the search
      // map may differ. Distinct programs or encodings are ambiguous.
      const copy = dict.clone();
      copy.delete(PDFName.of('ToUnicode'));
      candidates.set(copy.toString(), copy);
    }
    if (candidates.size !== 1) throw new Error('Cannot identify the original legacy font');
    const copy = [...candidates.values()][0];
    const hex = (code: number) => code.toString(16).padStart(composite ? 4 : 2, '0');
    const codes = new Set([...font.glyphs.values()].filter(g => g.composite === composite).map(g => g.code));
    const map = unicodeMap([...codes].map(code => `<${hex(code)}> <00AD>`), composite ? 2 : 1);
    const ctx = this.document.context;
    copy.set(PDFName.of('ToUnicode'), ctx.register(ctx.flateStream(map)));
    const key = page.node.newFontDictionary('Legacy', ctx.register(copy));
    keys.set(id, key);
    return key;
  }

  constructor(document: PDFDocument) { this.document = document; }

  private async font(id: DevanagariFontId): Promise<EmbeddedFont> {
    const existing = this.fonts.get(id);
    if (existing) return existing;
    const loaded = fontFor(id);
    const module = await import('@pdf-lib/fontkit');
    this.document.registerFontkit((module as any).default ?? module);
    const font = await this.document.embedFont(loaded.bytes, { subset: false });
    await font.embed();
    const embedded = { font, face: loaded.face, nextCid: 1, gids: [0], unicode: [''], widths: [0], cids: new Map<string, number>() };
    this.fonts.set(id, embedded);
    return embedded;
  }

  private pageKey(page: PDFPage, id: DevanagariFontId, font: PDFFont): PDFName {
    let keys = this.pageKeys.get(page);
    if (!keys) { keys = new Map(); this.pageKeys.set(page, keys); }
    let key = keys.get(id);
    if (!key) {
      key = page.node.newFontDictionary(font.name, font.ref);
      keys.set(id, key);
    }
    return key;
  }

  private cid(state: EmbeddedFont, gid: number, unicode: string, width: number): string {
    // Widths are kept to a hundredth of a unit (1/100,000 of the font size), far below anything
    // drawn, so the same glyph or hidden letter at the same width is one code. A new code per
    // occurrence ran out of codes after about 1,100 pages of watermark.
    const safeWidth = Number.isFinite(width) ? Math.round(Math.max(0, width) * 100) / 100 : 0;
    const key = `${gid}|${unicode}|${safeWidth}`;
    let cid = state.cids.get(key);
    if (cid === undefined) {
      if (state.nextCid > 0xffff) throw new Error('This paragraph exceeds the PDF font character limit');
      cid = state.nextCid++;
      state.gids[cid] = gid;
      state.unicode[cid] = unicode;
      state.widths[cid] = safeWidth;
      state.cids.set(key, cid);
    }
    return cid.toString(16).padStart(4, '0');
  }

  async drawLine(page: PDFPage, pieces: ShapedLinePiece[], fontSize: number, color: Color, rotationDegrees: number, opacity?: number): Promise<void> {
    if (pieces.length === 0) return;
    const angle = rotationDegrees * Math.PI / 180;
    const a = Math.cos(angle), b = Math.sin(angle), c = -b, d = a;
    const emptyActualText = this.document.context.obj({ ActualText: PDFHexString.fromText('') });
    page.pushOperators(pushGraphicsState());
    let currentAlpha = 1;
    page.pushOperators(
      PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [PDFName.of('Span'), emptyActualText as any]),
      beginText(),
    );
    for (const piece of pieces) {
      const alpha = Math.max(0, Math.min(1, piece.opacity ?? opacity ?? 1));
      if (alpha !== currentAlpha) {
        page.pushOperators(setGraphicsState(textAlphaKey(page, alpha)));
        currentAlpha = alpha;
      }
      const requestedSize = piece.fontSize ?? fontSize;
      const legacy = piece.legacy && legacyGlyphs(piece.text, piece.legacy);
      if (legacy && piece.legacy) {
        page.pushOperators(setFillingColor(piece.color ?? color), setTextMatrix(a, b, c, d, piece.x, piece.y));
        if (piece.boldStroke) page.pushOperators(
          setStrokingColor(piece.color ?? color), setLineWidth(piece.boldStroke), setTextRenderingMode(2),
        );
        for (let i = 0; i < legacy.length;) {
          const { composite } = legacy[i];
          const key = this.legacyKey(page, piece.legacy, composite);
          let codes = '';
          while (i < legacy.length && legacy[i].composite === composite) {
            codes += legacy[i++].code.toString(16).padStart(composite ? 4 : 2, '0');
          }
          page.pushOperators(setFontAndSize(key, requestedSize), showText(PDFHexString.of(codes)));
        }
        if (piece.boldStroke) page.pushOperators(setTextRenderingMode(0));
        continue;
      }
      const size = fallbackSize(requestedSize, piece.fontId, piece.legacy);
      const state = await this.font(piece.fontId);
      const key = this.pageKey(page, piece.fontId, state.font);
      page.pushOperators(setFontAndSize(key, size), setFillingColor(piece.color ?? color));
      const slant = piece.italic && !piece.fontId.startsWith('Embedded') ? 0.2 : 0;
      let advance = 0;
      const shaped = layoutBySyllable(state.face, piece.text);
      if (shaped.glyphs.some((glyph) => glyph.id === 0 || glyph.id >= state.face.numGlyphs)) throw new Error('The selected font cannot draw this paragraph');
      shaped.glyphs.forEach((glyph, index) => {
        const position = shaped.positions[index];
        const dx = (advance + position.xOffset) * size / state.face.unitsPerEm;
        const dy = position.yOffset * size / state.face.unitsPerEm;
        const x = piece.x + a * dx + c * dy;
        const y = piece.y + b * dx + d * dy;
        const code = this.cid(state, glyph.id, '00AD', glyph.advanceWidth * 1000 / state.face.unitsPerEm);
        page.pushOperators(setTextMatrix(a, b, c + a * slant, d + b * slant, x, y), showText(PDFHexString.of(code)));
        advance += position.xAdvance;
      });
    }
    page.pushOperators(endText(), PDFOperator.of(PDFOperatorNames.EndMarkedContent), popGraphicsState());

    // One hidden run per line avoids space guesses between the visible, individually positioned glyphs.
    const first = pieces[0];
    const logicalText = pieces.map((piece) => piece.text).join('');
    const logicalCharacters = [...logicalText];
    if (logicalCharacters.length === 0) return;
    const state = await this.font(first.fontId);
    const key = this.pageKey(page, first.fontId, state.font);
    const width = Math.max(0, pieces.reduce((sum, piece) => sum + piece.width, 0));
    const glyphWidth = width / logicalCharacters.length / fontSize * 1000;
    const codes = logicalCharacters.map((character) => this.cid(state, 0, utf16Hex(character), glyphWidth)).join('');
    page.pushOperators(
      pushGraphicsState(), beginText(), setFontAndSize(key, fontSize), setTextRenderingMode(3),
      setTextMatrix(a, b, c, d, first.x, first.y), showText(PDFHexString.of(codes)),
      endText(), popGraphicsState(),
    );
  }

  /** Replace pdf-lib's one-to-one cmap with this export's visible glyphs and logical text CIDs. */
  finish(): void {
    for (const state of this.fonts.values()) {
      const dictionary = this.document.context.lookup(state.font.ref, PDFDict);
      const descendants = dictionary.lookup(PDFName.of('DescendantFonts'), PDFArray);
      const descendant = descendants.lookup(0, PDFDict);
      const glyphMap = new Uint8Array(state.nextCid * 2);
      const widths: Array<number | number[]> = [];
      const entries: string[] = [];
      for (let cid = 1; cid < state.nextCid; cid += 1) {
        const gid = state.gids[cid];
        glyphMap[cid * 2] = gid >> 8;
        glyphMap[cid * 2 + 1] = gid & 0xff;
        widths.push(cid, [state.widths[cid]]);
        entries.push(`<${cid.toString(16).padStart(4, '0')}> <${state.unicode[cid]}>`);
      }
      descendant.set(PDFName.of('CIDToGIDMap'), this.document.context.register(this.document.context.flateStream(glyphMap)));
      descendant.set(PDFName.of('W'), this.document.context.obj(widths));
      const cmap = unicodeMap(entries, 2);
      dictionary.set(PDFName.of('ToUnicode'), this.document.context.register(this.document.context.flateStream(cmap)));
    }
  }
}
