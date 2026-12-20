import 'regenerator-runtime/runtime.js';
import { createFontFace } from './pdfFontFace.ts';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream, decodePDFRawStream } from 'pdf-lib';
import { registerEditFace, releaseEditFaces } from './pdfEditFaces.ts';
import {
  countInkedCodePoints, hasSerifs, isBlankCodePoint, measureShape, rebuildFont, stemRatio, type RebuildOptions, type RebuildSource,
} from './pdfFontRebuild.ts';
import { chooseLookalike, loadLookalikeBytes, type LookalikeClass } from './pdfLookalikeFonts.ts';
import { completeDevanagariMap, layoutBySyllable, type RecoveryFontkitFont } from './pdfDevanagariRecovery.ts';

export type EmbeddedPdfFontId = `Embedded${number}`;
type ShapedGlyph = { id: number; advanceWidth: number; codePoints?: number[]; path?: { commands: unknown[] } };
export type ShapingFace = {
  unitsPerEm: number;
  numGlyphs: number;
  /** Read from the name table; throws when the program has none. */
  postscriptName?: string;
  cff?: unknown;
  'OS/2'?: { fsType?: { noEmbedding?: boolean; viewOnly?: boolean; bitmapOnly?: boolean; noSubsetting?: boolean } };
  cmap?: { tables?: Array<{ platformID: number; encodingID: number }> };
  hasGlyphForCodePoint: (codePoint: number) => boolean;
  layout: (text: string) => {
    direction: string;
    script: string;
    glyphs: ShapedGlyph[];
    positions: Array<{ xAdvance: number; yAdvance: number; xOffset: number; yOffset: number }>;
  };
};

export interface EmbeddedPdfFont {
  bytes: Uint8Array;
  face: ShapingFace;
  cssFamily: string;
  browserFace?: FontFace;
  /** Rebuilt from the document font's outlines, with lookalike fills (see `prepareEditFonts`). */
  rebuilt?: boolean;
}

type Fontkit = { create: (bytes: Uint8Array) => any };
type Load = {
  promise: Promise<void>;
  active: boolean;
  ids: Set<EmbeddedPdfFontId>;
  faceNames: Set<string>;
};

const fonts = new Map<EmbeddedPdfFontId, EmbeddedPdfFont>();
const loads = new WeakMap<File, Load>();
const documentFonts = new WeakMap<File, Map<string, EmbeddedPdfFontId>>();
/** Every readable font program in the document, usable for new text or not, by font name. */
const documentPrograms = new WeakMap<File, Map<string, { face: ShapingFace & RebuildSource; restricted: boolean }>>();
/** Names of the fonts this PDF carries a program for, readable by fontkit or not (Type 1, CFF). */
const documentEmbeddedNames = new WeakMap<File, Set<string>>();
const rebuiltFonts = new WeakMap<File, Map<string, EmbeddedPdfFontId | null>>();
const rebuilding = new WeakMap<File, Map<string, Promise<boolean>>>();
const inkCache = new Map<EmbeddedPdfFontId, Map<number, boolean>>();
let nextFont = 1;
let fontkitModule: Fontkit | null = null;

const loadFontkit = async (): Promise<Fontkit> => {
  if (!fontkitModule) {
    const module = await import('@pdf-lib/fontkit');
    fontkitModule = ((module as any).default ?? module) as Fontkit;
  }
  return fontkitModule;
};

/**
 * Subsets written by macOS and iOS often map characters only through the old Mac table.
 * The PDF writer reads that table, but WebKit draws such a font with blank and stand-in
 * letters, so only a font with a Unicode table is handed to the browser.
 */
export const browserCanDrawFont = (face: Pick<ShapingFace, 'cmap'>): boolean =>
  face.cmap?.tables?.some(({ platformID, encodingID }) =>
    platformID === 0 || (platformID === 3 && (encodingID === 1 || encodingID === 10))) ?? false;

export const embeddedPdfFont = (id: EmbeddedPdfFontId) => fonts.get(id);
export const documentEmbeddedFontsReady = (file: File) => documentFonts.has(file);

/**
 * A font licence that forbids embedding (or allows only bitmaps) is honoured. "Preview & Print"
 * is not refused: the program is already embedded in this document, and the editor reuses it only
 * to write text back into the same document, as an in-place edit of its existing text does.
 */
const restrictedFont = (face: ShapingFace) => {
  const rights = face['OS/2']?.fsType;
  return Boolean(rights?.noEmbedding || rights?.bitmapOnly);
};

const FONT_FILE_KEYS = ['FontFile', 'FontFile2', 'FontFile3'].map((key) => PDFName.of(key));

/**
 * Every font descriptor in the document, direct or indirect. Microsoft Print to PDF writes the
 * CIDFont and its descriptor inline in DescendantFonts, and TeX writers often leave out the
 * descriptor's /Type, so a descriptor is any dictionary typed as one or carrying a font program.
 */
const fontDescriptors = (pdf: PDFDocument): PDFDict[] => {
  const found: PDFDict[] = [];
  // Direct objects cannot form a cycle; references are not followed, since each indirect object
  // is visited on its own.
  const visit = (value: unknown) => {
    if (value instanceof PDFArray) {
      for (const item of value.asArray()) visit(item);
      return;
    }
    if (!(value instanceof PDFDict)) return;
    if (value.get(PDFName.of('Type'))?.toString() === '/FontDescriptor'
      || FONT_FILE_KEYS.some((key) => value.has(key))) found.push(value);
    for (const [, item] of value.entries()) visit(item);
  };
  for (const [, object] of pdf.context.enumerateIndirectObjects()) visit(object instanceof PDFStream ? object.dict : object);
  return found;
};

/** Read the original font stream, rather than PDF.js's browser-rewritten copy of it. */
export const loadDocumentEmbeddedFonts = (file: File): Promise<void> => {
  const previous = loads.get(file);
  if (previous) return previous.promise;
  const load: Load = { promise: Promise.resolve(), active: true, ids: new Set(), faceNames: new Set() };
  load.promise = (async () => {
    const pdf = await PDFDocument.load(new Uint8Array(await file.arrayBuffer()));
    const fontkit = await loadFontkit();
    const matched = new Map<string, EmbeddedPdfFontId>();
    const programs = new Map<string, { face: ShapingFace & RebuildSource; restricted: boolean }>();
    documentPrograms.set(file, programs);
    const embeddedNames = new Set<string>();
    documentEmbeddedNames.set(file, embeddedNames);
    for (const object of fontDescriptors(pdf)) {
      if (!load.active) return;
      // TeX writers often store the name as an indirect object.
      const nameObject = pdf.context.lookup(object.get(PDFName.of('FontName')));
      const name = nameObject instanceof PDFName ? nameObject.decodeText() : null;
      const streamRef = object.get(PDFName.of('FontFile2')) ?? object.get(PDFName.of('FontFile3'));
      if (name && (streamRef || object.get(PDFName.of('FontFile')))) {
        embeddedNames.add(name);
        embeddedNames.add(nameObject!.toString().slice(1));
      }
      if (!name || !streamRef || matched.has(name) || programs.has(name)) continue;
      const stream = pdf.context.lookup(streamRef);
      if (!(stream instanceof PDFRawStream)) continue;
      try {
        const bytes = decodePDFRawStream(stream).decode();
        const face = createFontFace<ShapingFace & RebuildSource>(fontkit, bytes);
        if (!face) continue;
        // Word's subsets leave the virama, nukta and some letters out of a Devanagari font's map,
        // though the program draws them in every half form; named again, the font can shape new
        // text in the document's own face.
        completeDevanagariMap(face as unknown as RecoveryFontkitFont);
        if (!face.unitsPerEm || !face.numGlyphs || typeof face.layout !== 'function'
          || typeof face.hasGlyphForCodePoint !== 'function') continue;
        const program = { face, restricted: restrictedFont(face) };
        programs.set(name, program);
        // PDFName escapes spaces as #20; PDF.js reports the decoded PostScript name.
        programs.set(nameObject!.toString().slice(1), program);
        if (program.restricted) continue;
        // pdf-lib names the saved font from the program's name table and builds its descriptor from
        // the post, hhea and OS/2 tables, lazily inside save(); a subset without one of them cannot
        // be written, so only its rebuilt copy (which writes every table) is used.
        if (!programEmbeds(face)) continue;
        const id: EmbeddedPdfFontId = `Embedded${nextFont++}`;
        const cssFamily = `PDF Chef ${id}`;
        let browserFace: FontFace | undefined;
        if (typeof document !== 'undefined' && typeof FontFace !== 'undefined' && browserCanDrawFont(face)) {
          try {
            const candidate = new FontFace(cssFamily, bytes.slice().buffer);
            await candidate.load();
            if (!load.active) return;
            document.fonts.add(candidate);
            browserFace = candidate;
          } catch {
            // The browser's font sanitiser refuses many PDF subsets. Save can still write with the
            // program, and a rebuilt copy (prepareEditFonts) is what the screen draws instead.
          }
        }
        fonts.set(id, { bytes, face, cssFamily, browserFace });
        load.ids.add(id);
        matched.set(name, id);
        matched.set(nameObject!.toString().slice(1), id);
      } catch {
        // Some subsets lack a usable Unicode cmap or font program. Keep the existing fallback.
      }
    }
    if (load.active) documentFonts.set(file, matched);
  })().catch(() => { if (load.active) documentFonts.set(file, new Map()); });
  loads.set(file, load);
  return load.promise;
};

/** Release both parsed font programs and browser faces, including a load still in progress. */
export const releaseDocumentEmbeddedFonts = (file: File): void => {
  const load = loads.get(file);
  if (load) {
    load.active = false;
    for (const id of load.ids) {
      const browserFace = fonts.get(id)?.browserFace;
      if (browserFace && typeof document !== 'undefined') document.fonts.delete(browserFace);
      fonts.delete(id);
      inkCache.delete(id);
    }
    releaseEditFaces(load.faceNames);
  }
  loads.delete(file);
  documentFonts.delete(file);
  documentPrograms.delete(file);
  documentEmbeddedNames.delete(file);
  rebuiltFonts.delete(file);
  rebuilding.delete(file);
};

/**
 * Whether a glyph has an outline. Subsets routinely keep a letter in the character map and
 * remove its outline, so a mapped glyph is not proof that anything will be drawn.
 */
const glyphInked = (id: EmbeddedPdfFontId, glyph: ShapedGlyph) => {
  const codePoints = glyph.codePoints ?? [];
  if (codePoints.length > 0 && codePoints.every((codePoint) => isBlankCodePoint(codePoint) || codePoint === 0x200c || codePoint === 0x200d)) {
    return true;
  }
  let known = inkCache.get(id);
  if (!known) {
    known = new Map();
    inkCache.set(id, known);
  }
  let inked = known.get(glyph.id);
  if (inked === undefined) {
    try {
      inked = (glyph.path?.commands.length ?? 1) > 0;
    } catch {
      inked = false;
    }
    known.set(glyph.id, inked);
  }
  return inked;
};

export const canDrawEmbeddedText = (text: string, id: EmbeddedPdfFontId): boolean => {
  const face = fonts.get(id)?.face;
  if (!face) return false;
  try {
    // Symbol and Mac Roman cmaps can return the same inked glyph for every
    // non-ASCII code point. Fontkit's coverage check alone cannot prove it.
    if (/[^\x00-\x7f]/u.test(text) && !browserCanDrawFont(face)) return false;
    // XeTeX subsets map the space to a glyph with no advance, since TeX places words itself; text
    // written with real spaces then ran together ("Mapo-gu,Seoul,RepublicofKorea").
    if (text.includes(' ') && !((face.layout(' ').glyphs[0]?.advanceWidth ?? 0) > 0)) return false;
    for (const line of text.replace(/\t/g, '    ').split(/\r\n|\r|\n/)) {
      for (const character of line) {
        const codePoint = character.codePointAt(0)!;
        if (/\s/u.test(character) || codePoint === 0x200c || codePoint === 0x200d) continue;
        if (!face.hasGlyphForCodePoint(codePoint)) return false;
      }
      if (layoutBySyllable(face, line).glyphs.some(glyph => glyph.id === 0 || glyph.id >= face.numGlyphs || !glyphInked(id, glyph))) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
};

export const matchingEmbeddedPdfFont = (
  file: File | undefined, psName: string | undefined, text: string,
): EmbeddedPdfFontId | null => {
  const id = file && psName ? documentFonts.get(file)?.get(psName) : undefined;
  return id && canDrawEmbeddedText(text, id) ? id : null;
};

/** The ordinary PDF writer cannot position marks or apply bidirectional text layout. */
const drawsSimply = (id: EmbeddedPdfFontId, text: string): boolean => {
  if (!canDrawEmbeddedText(text, id)) return false;
  const face = fonts.get(id)!.face;
  try {
    if (/[‎‏‪-‮⁦-⁩]/u.test(text)) return false;
    // A Latin-leading line can report ltr even though an embedded Hebrew/Arabic stretch needs bidi.
    for (const character of new Set(text)) {
      if (character.codePointAt(0)! > 0x7f && face.layout(character).direction !== 'ltr') return false;
    }
    for (const line of text.replace(/\t/g, '    ').split(/\r\n|\r|\n/)) {
      if (!line) continue;
      const run = face.layout(line);
      if (run.direction !== 'ltr' || run.positions.length !== run.glyphs.length) return false;
      const simpleKerning = ['latn', 'grek', 'cyrl', 'zzzz', 'zyyy'].includes(run.script);
      if (run.positions.some((position, index) => position.xOffset !== 0 || position.yOffset !== 0
        || position.yAdvance !== 0 || (!simpleKerning && position.xAdvance !== run.glyphs[index].advanceWidth))) return false;
    }
    return true;
  } catch { return false; }
};

export const matchingSimpleEmbeddedPdfFont = (
  file: File | undefined, psName: string | undefined, text: string,
): EmbeddedPdfFontId | null => {
  const id = file && psName ? documentFonts.get(file)?.get(psName) : undefined;
  return id && drawsSimply(id, text) ? id : null;
};

/** What the editor knows about a document font: PDF.js's record of it, plus its class. */
export interface EditFontSource {
  key: string;
  psName: string;
  loadedName: string;
  /** The program PDF.js repaired to draw the page. */
  data: Uint8Array | null;
  isType3: boolean;
  vertical: boolean;
  bold: boolean;
  italic: boolean;
  klass: LookalikeClass;
  fontMatrix?: number[] | null;
  /** See PdfFontDescriptor.advances. */
  advances?: Map<number, number>;
  ligatureStarts?: RebuildOptions['ligatureStarts'];
}

const sourceKey = (source: Pick<EditFontSource, 'loadedName' | 'key'>) => source.loadedName || source.key;
const STANDARD_MATRIX = [0.001, 0, 0, 0.001, 0, 0];
const standardMatrix = (matrix: number[] | null | undefined) =>
  !matrix || (matrix.length === 6 && matrix.every((value, index) => Math.abs(value - STANDARD_MATRIX[index]) < 1e-7));

const rebuildEditFont = async (
  file: File, load: Load, source: EditFontSource, fontkit: Fontkit,
  readBytes?: (url: string) => Promise<Uint8Array>,
): Promise<EmbeddedPdfFontId | null> => {
  if (source.isType3 || source.vertical) return null;
  // A font the PDF only names is drawn with a stand-in by PDF.js and by the save alike.
  const names = documentEmbeddedNames.get(file);
  if (!names?.has(source.psName) && !names?.has(source.psName.replace(/-Identity-[HV]$/, ''))) return null;
  const program = documentPrograms.get(file)?.get(source.psName);
  if (program?.restricted) return null;
  // The page's own program first: on a tie it is exactly what the reader sees.
  const candidates: RebuildSource[] = [];
  const pageFace = source.data?.length && standardMatrix(source.fontMatrix)
    ? createFontFace<RebuildSource>(fontkit, source.data) : null;
  if (pageFace) candidates.push(pageFace);
  if (program && browserCanDrawFont(program.face)) candidates.push(program.face);
  let best: RebuildSource | null = null;
  let bestCount = 0;
  for (const candidate of candidates) {
    const count = countInkedCodePoints(candidate);
    if (count > bestCount) { best = candidate; bestCount = count; }
  }
  if (!best) return null;
  const shape = measureShape(best);
  // A name says little about an unfamiliar family (Bodoni, Bell MT): its letters say whether it
  // has serifs, and a sans fill inside serif words is the first thing a reader notices.
  const serifs = source.klass === 'monospace' ? null : hasSerifs(best);
  const klass = serifs === null ? source.klass : serifs ? 'serif' : 'sans-serif';
  let fill: { source: RebuildSource; codePoints: number[] } | null = null;
  try {
    const bytes = await loadLookalikeBytes(chooseLookalike({
      psName: source.psName, klass, bold: source.bold, italic: source.italic,
      widths: shape.widths, capRatio: shape.capRatio, stem: stemRatio(best),
    }), readBytes);
    const face = createFontFace<RebuildSource>(fontkit, bytes);
    if (face) fill = { source: face, codePoints: face.characterSet };
  } catch {
    // Without a lookalike the rebuilt font still draws every letter the document has.
  }
  if (!load.active) return null;
  const result = rebuildFont(best, {
    name: source.psName, bold: source.bold, italic: source.italic, fill, advances: source.advances,
    ligatureStarts: best === pageFace ? source.ligatureStarts : undefined,
  });
  if (!result) return null;
  const face = createFontFace<ShapingFace>(fontkit, result.bytes);
  if (!face) return null;
  const id: EmbeddedPdfFontId = `Embedded${nextFont++}`;
  const cssFamily = `PDF Chef ${id}`;
  let browserFace: FontFace | undefined;
  if (typeof document !== 'undefined' && typeof FontFace !== 'undefined') {
    try {
      const candidate = new FontFace(cssFamily, result.bytes.slice().buffer);
      await candidate.load();
      if (!load.active) return null;
      document.fonts.add(candidate);
      browserFace = candidate;
    } catch {
      // Save still writes with it; the screen keeps the page's own face.
    }
  }
  fonts.set(id, { bytes: result.bytes, face, cssFamily, browserFace, rebuilt: true });
  load.ids.add(id);
  if (browserFace && source.loadedName) {
    registerEditFace(source.loadedName, { cssFamily, codePoints: result.codePoints });
    load.faceNames.add(source.loadedName);
  }
  return id;
};

/**
 * Rebuild the given document fonts for editing: each one's own outlines, from whichever program
 * draws more letters, with the letters it lacks filled from the closest lookalike. Resolves true
 * when a font became available, so the editor can plan again.
 */
/**
 * Whether pdf-lib can write this program as it is. pdf-lib reads these getters when it builds the
 * font descriptor during `save()`, where a throw is too late to catch per paragraph: a font with no
 * `post` table (XeTeX, Microsoft Print to PDF) failed the whole save (rounds 02-04).
 */
export const programEmbeds = (face: unknown): boolean => {
  const font = face as {
    postscriptName?: string; italicAngle?: number; ascent?: number; descent?: number;
    capHeight?: number; xHeight?: number; bbox?: unknown; post?: { isFixedPitch?: unknown };
    unitsPerEm?: number;
  };
  try {
    if (!font.postscriptName || !font.unitsPerEm) return false;
    const numbers = [font.italicAngle, font.ascent, font.descent, font.capHeight, font.xHeight];
    if (!numbers.every((value) => value === undefined || Number.isFinite(value))) return false;
    if (!font.bbox || !font.post) return false;
    void font.post.isFixedPitch;
    return true;
  } catch {
    return false;
  }
};

export const prepareEditFonts = async (
  file: File, sources: EditFontSource[], readBytes?: (url: string) => Promise<Uint8Array>,
): Promise<boolean> => {
  await loadDocumentEmbeddedFonts(file);
  const load = loads.get(file);
  if (!load?.active) return false;
  const fontkit = await loadFontkit();
  let done = rebuiltFonts.get(file);
  if (!done) rebuiltFonts.set(file, done = new Map());
  let pending = rebuilding.get(file);
  if (!pending) rebuilding.set(file, pending = new Map());
  const tasks = sources.flatMap((source) => {
    const key = sourceKey(source);
    if (!key || done!.has(key)) return [];
    // A font PDF.js has not read yet is tried again once it has.
    if (!source.data?.length && !documentPrograms.get(file)?.has(source.psName)) return [];
    const running = pending!.get(key);
    if (running) return [running];
    const task = rebuildEditFont(file, load, source, fontkit, readBytes)
      .catch(() => null)
      .then((id) => {
        if (!load.active) return false;
        done!.set(key, id);
        return id !== null;
      })
      .finally(() => pending!.delete(key));
    pending!.set(key, task);
    return [task];
  });
  return (await Promise.all(tasks)).some(Boolean);
};

/**
 * The font a redrawn stretch of text is written with: the rebuilt document font when it can draw
 * all of it, else the original program when that can, else null (a standard font stands in).
 */
export const matchingEditFont = (
  file: File | undefined, source: Pick<EditFontSource, 'psName' | 'loadedName' | 'key'> | undefined, text: string,
): EmbeddedPdfFontId | null => {
  if (!file || !source) return null;
  const id = rebuiltFonts.get(file)?.get(sourceKey(source));
  if (id && drawsSimply(id, text)) return id;
  return matchingSimpleEmbeddedPdfFont(file, source.psName, text);
};

/**
 * Stand-ins for the three standard PDF faces: Liberation, renamed ChefFill, drawn to the same
 * widths as Helvetica, Times and Courier, so a paragraph keeps its line breaks. A standard face
 * has no code for ₹, ł, ő or ạ; a paragraph that needs one is written with its stand-in instead.
 * They are bundled, so they are loaded once for the session and never released with a document.
 */
type StandardFace = { family: string; bold?: boolean; italic?: boolean };
const standInNames = ['ChefFillSans', 'ChefFillSerif', 'ChefFillMono'].flatMap((family) =>
  ['Regular', 'Bold', 'Italic', 'BoldItalic'].map((style) => `${family}-${style}`));
const standIns = new Map<string, EmbeddedPdfFontId>();
let standInLoad: Promise<boolean> | null = null;
const standInName = (face: StandardFace) =>
  `${face.family === 'TimesRoman' ? 'ChefFillSerif' : face.family === 'Courier' ? 'ChefFillMono' : 'ChefFillSans'}-${
    face.bold && face.italic ? 'BoldItalic' : face.bold ? 'Bold' : face.italic ? 'Italic' : 'Regular'}`;

/** The stand-in for this standard face when it is loaded and can draw all of `text`, else null. */
export const standInFont = (face: StandardFace, text: string): EmbeddedPdfFontId | null => {
  const id = standIns.get(standInName(face));
  return id && drawsSimply(id, text) ? id : null;
};

/** Load the twelve stand-ins. Resolves true the first time they become available, so the editor plans again. */
export const loadStandInFonts = (readBytes?: (url: string) => Promise<Uint8Array>): Promise<boolean> => {
  // All callers waiting for this load must replan, including a Save during the first keystroke.
  if (standInLoad) return standInLoad;
  if (standIns.size === standInNames.length) return Promise.resolve(false);
  standInLoad = (async () => {
    const fontkit = await loadFontkit();
    const missing = standInNames.filter((name) => !standIns.has(name));
    const loaded = await Promise.all(missing.map(async (name) => {
      try {
        const bytes = await loadLookalikeBytes(name, readBytes);
        const face = createFontFace<ShapingFace>(fontkit, bytes);
        if (!face) return false;
        const id: EmbeddedPdfFontId = `Embedded${nextFont++}`;
        const cssFamily = `PDF Chef ${id}`;
        let browserFace: FontFace | undefined;
        if (typeof document !== 'undefined' && typeof FontFace !== 'undefined') {
          try {
            const candidate = new FontFace(cssFamily, bytes.slice().buffer);
            await candidate.load();
            document.fonts.add(candidate);
            browserFace = candidate;
          } catch {
            // Save still writes with it; the screen keeps the standard family.
          }
        }
        fonts.set(id, { bytes, face, cssFamily, browserFace });
        standIns.set(name, id);
        return true;
      } catch {
        return false;
      }
    }));
    return loaded.some(Boolean);
  })();
  // A partial failure can be retried without registering the successful faces twice.
  const clearPending = () => { standInLoad = null; };
  void standInLoad.then(clearPending, clearPending);
  return standInLoad;
};

export const measureEmbeddedText = (text: string, id: EmbeddedPdfFontId, size: number): number => {
  const face = fonts.get(id)?.face;
  if (!face) throw new Error('The document font is not loaded');
  // pdf-lib's Latin writer emits glyph advances without applying OpenType positioning.
  return face.layout(text.replace(/\t/g, '    ')).glyphs.reduce((sum, glyph) => sum + glyph.advanceWidth, 0)
    * size / face.unitsPerEm;
};
