/**
 * Recover the real Unicode text of Devanagari that a PDF stores with a wrong or missing text map.
 *
 * Word's PDF export with Mangal, Nirmala UI, Sakal Marathi or Surekh writes its ToUnicode map in
 * the order a word is typed while the glyphs are drawn in the order they are seen: the i-matra
 * is drawn before its consonant, so "जि" is drawn [ि, ज] and the map gives
 * each glyph the other's letter. Every later word that reuses those glyphs reads back wrong.
 * Chrome and Wikipedia exports leave conjunct glyphs with no character at all.
 *
 * The embedded font program still knows the truth. Its own character map names the plain letters,
 * and its substitution table (GSUB) says which letters every half form, conjunct, reph and matra
 * variant stands for. Read backwards, they give each drawn glyph its letters; the visual order is
 * then put back into the order the word is typed.
 *
 * A recovery is accepted only when it is proven: the recovered word, shaped again with the
 * document's own font program, must give exactly the glyphs the page draws. Anything else stays
 * unrecovered, and the editor keeps refusing to redraw it.
 */
import 'regenerator-runtime/runtime.js';
import { createFontFace, importFontkit } from './pdfFontFace.ts';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import type { DrawnGlyph, PositionedTextSource, TextItemTrace } from './pdfTextBlocks.ts';

/** The parts of a fontkit font this module reads. */
export interface RecoveryFontkitFont {
  numGlyphs: number;
  characterSet: number[];
  glyphForCodePoint: (codePoint: number) => { id: number };
  layout: (text: string) => { glyphs: Array<{ id: number }> };
  GSUB?: any;
  _cmapProcessor?: { lookup: (codePoint: number, variationSelector?: number) => number };
}

/**
 * A run of letters inside one glyph. A conjunct is one part; a ligature of a vowel sign with a
 * reph is two, because the reph moves to the front of its syllable in typed order and the vowel
 * sign does not.
 */
export interface GlyphPart {
  text: string;
  /** The ra + virama drawn above a later letter: typed before the syllable it sits on. */
  reph?: boolean;
  /** The i-matra, drawn before the consonant it is typed after. */
  preBase?: boolean;
}

export interface RecoveryFace {
  font: RecoveryFontkitFont;
  /**
   * The program has Devanagari substitutions, so fontkit shapes it as Word and HarfBuzz do.
   * Without them fontkit leaves the letters in typed order, where a shaper still moves the
   * i-matra in front of its syllable; that is then done here (see `shapeWithoutFeatures`).
   */
  shaped: boolean;
  /** The letters each glyph stands for. */
  glyphParts: Map<number, GlyphPart[]>;
  /** Letters the program's character map lacks, found from its substitutions instead. */
  inferred: Map<number, number>;
  /** For each glyph one substitution makes from another, the glyphs it is made from. */
  madeFrom: Map<number, number[]>;
  /** Proven words, by glyph sequence. */
  cache: Map<string, string | null>;
}

const VIRAMA = 0x094d;
const NUKTA = 0x093c;
const RA = 0x0930;
const I_MATRA = '\u093f';
const VIRAMA_TEXT = '\u094d';

export const isDevanagariCodePoint = (codePoint: number) => codePoint >= 0x0900 && codePoint <= 0x097f;
/** A Devanagari letter or sign: the block without the danda (\u0964, \u0965), which other Indic scripts share. */
const isDevanagariLetter = (codePoint: number) => isDevanagariCodePoint(codePoint) && codePoint !== 0x0964 && codePoint !== 0x0965;

/** The letters a glyph stands for, joined, or undefined when the font does not say. */
export const glyphText = (face: RecoveryFace, glyph: number) => face.glyphParts.get(glyph)?.map((part) => part.text).join('');

/** Glyph ids listed by an OpenType coverage table, in coverage index order. */
const coverageGlyphs = (coverage: any): number[] => {
  if (!coverage) return [];
  if (coverage.version === 1 || Array.isArray(coverage.glyphs)) return [...(coverage.glyphs ?? [])];
  const glyphs: number[] = [];
  for (const range of coverage.rangeRecords ?? []) {
    for (let glyph = range.start; glyph <= range.end; glyph += 1) glyphs.push(glyph);
  }
  return glyphs;
};

const toArray = (value: any): any[] => {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value.toArray === 'function') return value.toArray();
  if (typeof value.length === 'number' && typeof value.get === 'function') {
    return Array.from({ length: value.length }, (_, index) => value.get(index));
  }
  return [...value];
};

interface Substitution {
  lookup: number;
  /**
   * Single and ligature substitutions: input glyphs (first, then components) to one output.
   * Alternate substitutions (type 3) are left out: they offer a reader's choice ('aalt' lists a
   * consonant's half form as one of its alternates), not what a shaper draws.
   */
  input: number[];
  output: number;
}

/** Every one-glyph-out substitution in the font, with the lookup it belongs to. */
const readSubstitutions = (gsub: any): Substitution[] => {
  const found: Substitution[] = [];
  toArray(gsub?.lookupList).forEach((lookup: any, lookupIndex: number) => {
    for (const raw of toArray(lookup?.subTables)) {
      // An extension subtable (type 7) names the real type beside the subtable it points to.
      const type = lookup.lookupType === 7 ? raw?.lookupType : lookup.lookupType;
      const table = lookup.lookupType === 7 ? raw?.extension : raw;
      if (!table) continue;
      const covered = coverageGlyphs(table.coverage);
      if (type === 1) {
        covered.forEach((glyph, index) => {
          const output = table.version === 1 || (table.deltaGlyphID !== undefined && !table.substitute)
            ? (glyph + table.deltaGlyphID) & 0xffff
            : toArray(table.substitute)[index];
          if (Number.isInteger(output)) found.push({ lookup: lookupIndex, input: [glyph], output });
        });
      } else if (type === 4) {
        covered.forEach((glyph, index) => {
          for (const ligature of toArray(toArray(table.ligatureSets)[index])) {
            const components = toArray(ligature?.components);
            if (Number.isInteger(ligature?.glyph)) found.push({ lookup: lookupIndex, input: [glyph, ...components], output: ligature.glyph });
          }
        });
      }
    }
  });
  return found;
};

/**
 * Subsets made by HarfBuzz (Chrome, Google Docs) can cover more glyphs in a context lookup than
 * they keep rule sets for; fontkit then stops the whole layout on the missing set. A missing set
 * has no rules, which is what it is given here, on this face only.
 */
const padContextRules = (gsub: any) => {
  for (const lookup of toArray(gsub?.lookupList)) {
    for (const raw of toArray(lookup?.subTables)) {
      const type = lookup.lookupType === 7 ? raw?.lookupType : lookup.lookupType;
      const table = lookup.lookupType === 7 ? raw?.extension : raw;
      if (!table || (type !== 5 && type !== 6)) continue;
      const key = table.version === 1 ? (type === 5 ? 'ruleSets' : 'chainRuleSets')
        : table.version === 2 ? (type === 5 ? 'classSet' : 'chainClassSet') : null;
      if (!key || !Array.isArray(table[key])) continue;
      const classDef = type === 5 ? table.classDef : table.inputClassDef;
      const classes = [...toArray(classDef?.classValueArray), ...toArray(classDef?.classRangeRecord).map((record: any) => record?.class)]
        .filter((value) => Number.isInteger(value));
      const needed = table.version === 1 ? coverageGlyphs(table.coverage).length : Math.max(table[key].length, ...classes.map((value) => value + 1));
      for (let index = 0; index < needed; index += 1) table[key][index] ??= [];
    }
  }
};

/** Lookup indexes reached by each feature tag. */
const featureLookups = (gsub: any): Map<string, Set<number>> => {
  const byTag = new Map<string, Set<number>>();
  for (const record of toArray(gsub?.featureList)) {
    const tag = String(record?.tag ?? '');
    const set = byTag.get(tag) ?? new Set<number>();
    for (const index of toArray(record?.feature?.lookupListIndexes)) set.add(index);
    byTag.set(tag, set);
  }
  return byTag;
};

/**
 * Which character a glyph should read as when the character map gives it several: the form NFC
 * keeps (a consonant and a separate nukta rather than the composed letter), a plain space and
 * hyphen rather than their variants.
 */
const preference = (codePoint: number) => {
  if (codePoint >= 0x0958 && codePoint <= 0x095f) return 5;
  if (codePoint === 0x0929 || codePoint === 0x0931 || codePoint === 0x0934) return 5;
  if (codePoint === 0x00a0 || codePoint === 0x00ad || codePoint === 0x2011 || codePoint === 0x200b) return 4;
  if (codePoint >= 0xe000 && codePoint <= 0xf8ff) return 9;
  if (codePoint === 0x25cc) return 8;
  return 0;
};

/** The most common value in a list, when it clearly is one. */
const consensus = (values: number[]): number | undefined => {
  const counts = new Map<number, number>();
  values.forEach((value) => counts.set(value, (counts.get(value) ?? 0) + 1));
  const ranked = [...counts].sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return undefined;
  if (ranked.length > 1 && ranked[1][1] * 2 > ranked[0][1]) return undefined;
  return ranked[0][0];
};

const CONSONANT = /^[\u0915-\u0939\u0958-\u095f\u0978-\u097f]$/u;

/**
 * Prepare a font program for recovery: name every glyph it can reach with letters, and fill in
 * the signs its character map leaves out. Word subsets the map to the letters a document uses as
 * plain characters, so the virama and nukta, which it only ever draws inside a half form or a
 * conjunct, are often missing; they are found as the second letter of the font's half forms and
 * nukta forms. Returns null for a font with no Devanagari to recover.
 */
export const prepareRecoveryFace = (font: RecoveryFontkitFont, assume?: Map<number, number>): RecoveryFace | null => {
  let characterSet: number[];
  try {
    characterSet = font.characterSet ?? [];
  } catch {
    return null;
  }
  if (!characterSet.some(isDevanagariLetter)) return null;
  const byGlyph = new Map<number, number[]>();
  for (const codePoint of characterSet) {
    let glyph = 0;
    try { glyph = font.glyphForCodePoint(codePoint).id; } catch { glyph = 0; }
    if (!glyph) continue;
    const list = byGlyph.get(glyph) ?? [];
    list.push(codePoint);
    byGlyph.set(glyph, list);
  }
  const glyphOf = new Map<number, number>();
  for (const [glyph, codePoints] of byGlyph) for (const codePoint of codePoints) glyphOf.set(codePoint, glyph);

  const glyphParts = new Map<number, GlyphPart[]>();
  const plain = (text: string): GlyphPart[] => [text === I_MATRA ? { text, preBase: true } : { text }];
  for (const [glyph, codePoints] of byGlyph) {
    const best = [...codePoints].sort((a, b) => preference(a) - preference(b) || a - b)[0];
    glyphParts.set(glyph, plain(String.fromCodePoint(best)));
  }
  const textOf = (glyph: number) => glyphParts.get(glyph)?.map((part) => part.text).join('');
  const consonant = (glyph: number) => CONSONANT.test(textOf(glyph) ?? '');

  let substitutions: Substitution[] = [];
  let features = new Map<string, Set<number>>();
  try {
    padContextRules(font.GSUB);
    substitutions = readSubstitutions(font.GSUB);
    features = featureLookups(font.GSUB);
  } catch {
    substitutions = [];
  }
  const inFeature = (tags: string[]) => {
    const lookups = new Set<number>();
    tags.forEach((tag) => features.get(tag)?.forEach((index) => lookups.add(index)));
    return (substitution: Substitution) => lookups.has(substitution.lookup);
  };

  // The virama and nukta, where the character map does not name them.
  const inferred = new Map<number, number>(assume);
  if (!glyphOf.has(VIRAMA)) {
    const ra = glyphOf.get(RA);
    const fromReph = substitutions.filter(inFeature(['rphf']))
      .filter((sub) => sub.input.length === 2 && sub.input[0] === ra).map((sub) => sub.input[1]);
    const fromHalf = substitutions.filter(inFeature(['half', 'haln']))
      .filter((sub) => sub.input.length === 2 && consonant(sub.input[0])).map((sub) => sub.input[1]);
    const virama = consensus([...fromReph, ...fromReph, ...fromHalf]);
    if (virama !== undefined && !glyphParts.has(virama)) inferred.set(VIRAMA, virama);
  }
  if (!glyphOf.has(NUKTA)) {
    const nukta = consensus(substitutions.filter(inFeature(['nukt']))
      .filter((sub) => sub.input.length === 2 && consonant(sub.input[0])).map((sub) => sub.input[1]));
    if (nukta !== undefined && !glyphParts.has(nukta) && nukta !== inferred.get(VIRAMA)) inferred.set(NUKTA, nukta);
  }
  for (const [codePoint, glyph] of inferred) glyphParts.set(glyph, plain(String.fromCodePoint(codePoint)));

  // Shaping needs the inferred letters in the character map too, including any found below.
  if (font._cmapProcessor) {
    const processor = font._cmapProcessor;
    const lookup = processor.lookup.bind(processor);
    processor.lookup = (codePoint: number, variationSelector?: number) => (
      variationSelector === undefined && inferred.has(codePoint) ? inferred.get(codePoint)! : lookup(codePoint, variationSelector)
    );
  }

  // Read the substitutions backwards until nothing new is learnt.
  const virama = glyphOf.get(VIRAMA) ?? inferred.get(VIRAMA);
  const ra = glyphOf.get(RA);
  const reph = inFeature(['rphf']);
  // Below-base and post-base forms. The first Devanagari specification ('deva') hands them to
  // the font as consonant + virama, though they stand for virama + consonant (the "्र" of
  // "त्र").
  const belowBase = inFeature(['blwf', 'pstf', 'vatu']);
  const partsOf = (sub: Substitution): GlyphPart[] => {
    const inputs = sub.input.map((glyph) => glyphParts.get(glyph)!);
    let parts: GlyphPart[];
    if (sub.input.length === 2 && sub.input[1] === virama && reph(sub) && sub.input[0] === ra) {
      parts = [{ text: `\u0930${VIRAMA_TEXT}`, reph: true }];
    } else if (sub.input.length === 2 && sub.input[1] === virama && belowBase(sub) && consonant(sub.input[0])) {
      parts = [{ text: `${VIRAMA_TEXT}${textOf(sub.input[0])}` }];
    } else {
      // The first specification also hands a ligature its below-base consonant before the
      // virama: [\u0938\u094d, \u0924, \u0930, \u094d] is "\u0938\u094d\u0924\u094d\u0930". A consonant and a
      // virama after another consonant are put back in typed order.
      const flat = (inputs.flat() as GlyphPart[]).map((part) => ({ ...part }));
      for (let index = flat.length - 2; index >= 1; index -= 1) {
        const [before, part, next] = [flat[index - 1], flat[index], flat[index + 1]];
        if (!part.reph && !part.preBase && CONSONANT.test(part.text) && next.text === VIRAMA_TEXT
          && !before.reph && !before.preBase && /[\u0915-\u0939\u0958-\u095f\u0978-\u097f\u093c]$/u.test(before.text)) {
          flat.splice(index, 2, { text: `${VIRAMA_TEXT}${part.text}` });
        }
      }
      // Neighbouring plain parts merge; a reph or an i-matra stays a part of its own.
      parts = [];
      for (const part of flat) {
        const last = parts[parts.length - 1];
        if (last && !last.reph && !last.preBase && !part.reph && !part.preBase) parts[parts.length - 1] = { text: last.text + part.text };
        else parts.push({ ...part });
      }
    }
    return parts;
  };
  // First from the lookups a shaper applies by feature, then from those only a context calls,
  // for what is still unnamed: a context can swap a consonant for its half form and drop the
  // virama elsewhere, which read on its own names the half form as the plain consonant.
  const optional = inFeature(['aalt', 'salt', 'swsh', 'nalt', 'ornm', 'hist', 'titl', 'case', 'smcp', 'c2sc',
    ...Array.from({ length: 20 }, (_, index) => `ss${String(index + 1).padStart(2, '0')}`)]);
  const byFeature = inFeature([...features.keys()]);
  const stages = [
    substitutions.filter((sub) => byFeature(sub) && !optional(sub)),
    substitutions.filter((sub) => !byFeature(sub)),
  ];
  const derive = () => {
    for (const stage of stages) {
      let learnt = true;
      for (let pass = 0; learnt && pass < 12; pass += 1) {
        learnt = false;
        for (const sub of stage) {
          if (glyphParts.has(sub.output) || !sub.input.every((glyph) => glyphParts.has(glyph))) continue;
          glyphParts.set(sub.output, partsOf(sub));
          learnt = true;
        }
      }
    }
  };
  derive();

  // A letter the map leaves out, from the order of the program's glyphs. Word keeps the glyph
  // numbers of the full font, whose letters run in Unicode order (\u0930 is 0x6f and \u0932 is
  // 0x71 in Sakal Marathi), so the glyph between two such neighbours is the letter between
  // them: the eyelash ra (\u0931) of Marathi's "\u0931\u094d\u092f\u093e", which Word draws only
  // inside its half form. It is trusted only where two letters on each side, within four, keep
  // the same step and at most one breaks it (Sakal Marathi maps \u0932 to a variant glyph), and
  // the glyph is one the substitutions use but do not make.
  const made = new Set(substitutions.map((sub) => sub.output));
  const used = new Set(substitutions.flatMap((sub) => sub.input));
  for (let codePoint = 0x0904; codePoint <= 0x0939; codePoint += 1) {
    if (glyphOf.has(codePoint) || inferred.has(codePoint)) continue;
    const step = (offset: number) => {
      const glyph = glyphOf.get(codePoint + offset);
      return glyph === undefined ? undefined : glyph - (codePoint + offset);
    };
    const before = [-1, -2, -3, -4].map(step).filter((value): value is number => value !== undefined);
    const after = [1, 2, 3, 4].map(step).filter((value): value is number => value !== undefined);
    const offset = consensus([...before, ...after]);
    if (offset === undefined) continue;
    const agree = (values: number[]) => values.filter((value) => value === offset).length;
    if (agree(before) < 2 || agree(after) < 2 || before.length + after.length - agree(before) - agree(after) > 1) continue;
    const glyph = codePoint + offset;
    if (glyphParts.has(glyph) || made.has(glyph) || !used.has(glyph)) continue;
    inferred.set(codePoint, glyph);
    glyphParts.set(glyph, plain(String.fromCodePoint(codePoint)));
  }
  derive();

  const shaped = toArray(font.GSUB?.scriptList).some((record: any) => record?.tag === 'deva' || record?.tag === 'dev2')
    && substitutions.length > 0;
  const madeFrom = new Map<number, number[]>();
  for (const sub of substitutions) {
    if (sub.input.length === 1) madeFrom.set(sub.output, [...(madeFrom.get(sub.output) ?? []), sub.input[0]]);
  }
  return { font, shaped, glyphParts, inferred, madeFrom, cache: new Map() };
};

/**
 * Name again, in a font program's own character map, the Devanagari letters its map leaves out
 * (see `prepareRecoveryFace`), so that it can shape new text. Changes only this font object.
 */
export const completeDevanagariMap = (font: RecoveryFontkitFont): void => {
  try { prepareRecoveryFace(font); } catch { /* A font this cannot read keeps its own map. */ }
};

/** Signs written after the consonant cluster they belong to. */
const VOWEL_SIGN = /^[\u0900-\u0903\u093a\u093b\u093e-\u094c\u094e\u094f\u0951-\u0957\u0962\u0963]+$/u;

/**
 * Candidate typed orders for one word's glyphs, most likely first: each i-matra moved after the
 * consonant cluster it is drawn in front of, each reph moved to the start of its syllable.
 */
const typedOrders = (face: RecoveryFace, glyphs: number[]): string[] => {
  // A virama drawn as a glyph of its own makes a half form with the consonant before it.
  const pieces: GlyphPart[] = [];
  for (const part of glyphs.flatMap((glyph) => face.glyphParts.get(glyph)!)) {
    const last = pieces[pieces.length - 1];
    if (part.text === VIRAMA_TEXT && last && !last.reph && !last.preBase && !last.text.endsWith(VIRAMA_TEXT)) pieces[pieces.length - 1] = { text: last.text + part.text };
    else pieces.push(part);
  }
  const endsHalf = (piece: GlyphPart) => !piece.reph && !piece.preBase && piece.text.endsWith(VIRAMA_TEXT);
  const belowBase = (piece: GlyphPart | undefined) => Boolean(piece && !piece.reph && !piece.preBase
    && (piece.text.startsWith(VIRAMA_TEXT) || piece.text === '\u093c'));

  // The i-matra goes after the cluster that follows it: half forms, then a full consonant, then
  // any below-base forms and nukta.
  const moveMatras = (list: GlyphPart[]): GlyphPart[] => {
    const out = [...list];
    for (let index = 0; index < out.length; index += 1) {
      if (!out[index].preBase) continue;
      let end = index + 1;
      while (end < out.length && endsHalf(out[end])) end += 1;
      if (end >= out.length || out[end].reph || out[end].preBase) continue;
      end += 1;
      while (end < out.length && belowBase(out[end])) end += 1;
      const [matra] = out.splice(index, 1);
      out.splice(end - 1, 0, matra);
      index = end - 1;
    }
    return out;
  };
  // A reph goes before the cluster it sits on: back over vowel signs, the consonant, and the
  // half forms in front of it. `skipSigns` false tries the reph right after the consonant.
  const moveRephs = (list: GlyphPart[], skipSigns: boolean): GlyphPart[] => {
    const out = [...list];
    for (let index = 0; index < out.length; index += 1) {
      if (!out[index].reph) continue;
      let start = index - 1;
      if (skipSigns) while (start >= 0 && (VOWEL_SIGN.test(out[start].text) || out[start].preBase)) start -= 1;
      while (start >= 0 && belowBase(out[start])) start -= 1;
      if (start < 0) continue;
      start -= 1;
      while (start >= 0 && endsHalf(out[start])) start -= 1;
      start += 1;
      const [reph] = out.splice(index, 1);
      out.splice(start, 0, reph);
    }
    return out;
  };
  const text = (list: GlyphPart[]) => list.map((piece) => piece.text).join('');
  const matrasMoved = moveMatras(pieces);
  // The drawn order itself is never a candidate where it differs: a program that does not
  // reorder would prove it, though no one typed it.
  const candidates = [
    text(moveRephs(matrasMoved, true)),
    text(moveRephs(matrasMoved, false)),
    text(moveMatras(moveRephs(pieces, true))),
  ];
  return [...new Set(candidates)];
};

const shapeIds = (face: RecoveryFace, text: string): number[] | null => {
  try {
    return face.font.layout(text).glyphs.map((glyph) => glyph.id);
  } catch {
    return null;
  }
};

const sameIds = (a: number[] | null, b: number[]) => Boolean(a && a.length === b.length && a.every((id, index) => id === b[index]));

const C = '[\\u0915-\\u0939\\u0958-\\u095f\\u0978-\\u097f]';
const V = '[\\u0904-\\u0914\\u0960\\u0961\\u0972-\\u0977]';
const M = '[\\u093a\\u093b\\u093e-\\u094c\\u094e\\u094f\\u0955-\\u0957\\u0962\\u0963]';
const MOD = '[\\u0900-\\u0903\\u0951-\\u0954]';
/** A Devanagari orthographic syllable, or any other single character. */
const SYLLABLE = new RegExp(
  `${C}\\u093c?(?:\\u094d[\\u200c\\u200d]?${C}\\u093c?)*(?:\\u094d[\\u200c\\u200d]?|${M}*)${MOD}*|${V}\\u093c?${M}*${MOD}*|[\\s\\S]`,
  'gu',
);

/** Split into orthographic syllables (exported for tests). */
export const devanagariSyllables = (text: string): string[] => text.match(SYLLABLE) ?? [];

const DEVANAGARI_LETTER = /[\u0900-\u0963\u0966-\u097f]/u;

/** What each face draws for a syllable. A text says the same few hundred again and again. */
const shapedSyllables = new WeakMap<object, Map<string, { glyphs: unknown[]; positions: unknown[] }>>();

/**
 * Shape text as Word (Uniscribe) and HarfBuzz do: each Devanagari syllable on its own, and the
 * text between them in runs. fontkit lets a font's substitutions reach across syllables and even
 * words: Sakal Marathi's "\u093f\u0902" ligature took the anusvara of "\u092e\u0902\u0921\u0933\u093e\u091a\u0947" onto the
 * i-matra of the word before it.
 */
export const layoutBySyllable = <G, P>(
  face: { layout: (text: string) => { glyphs: G[]; positions: P[] } },
  text: string,
): { glyphs: G[]; positions: P[] } => {
  if (!DEVANAGARI_LETTER.test(text)) return face.layout(text);
  const chunks: string[] = [];
  for (const syllable of devanagariSyllables(text)) {
    const last = chunks.length - 1;
    if (last >= 0 && !DEVANAGARI_LETTER.test(syllable) && !DEVANAGARI_LETTER.test(chunks[last])) chunks[last] += syllable;
    else chunks.push(syllable);
  }
  let known = shapedSyllables.get(face) as Map<string, { glyphs: G[]; positions: P[] }> | undefined;
  if (!known) shapedSyllables.set(face, known = new Map());
  const glyphs: G[] = [];
  const positions: P[] = [];
  for (const chunk of chunks) {
    let shaped = known.get(chunk);
    if (!shaped) {
      shaped = face.layout(chunk);
      // The text between syllables can be any length and seldom comes back, but for a space.
      if (chunk === ' ' || DEVANAGARI_LETTER.test(chunk)) known.set(chunk, shaped);
    }
    glyphs.push(...shaped.glyphs);
    positions.push(...shaped.positions);
  }
  return { glyphs, positions };
};

/**
 * Word (through Uniscribe) and HarfBuzz apply a Devanagari font's substitutions one syllable at
 * a time; fontkit lets them reach across syllables ("\u0928\u093f\u0930\u094d\u0923" fuses the first
 * syllable's i-matra with the second's reph). Shaping syllable by syllable gives what they draw,
 * and is the only proof accepted: across syllables, fontkit also builds the "\u0938\u094d\u0924\u094d\u0930"
 * ligature from the different word "\u0938\u094d\u0924\u0930\u094d", whose glyphs reach the font in the same order.
 */
const shapeBySyllable = (face: RecoveryFace, text: string): number[] | null => {
  const ids: number[] = [];
  for (const syllable of devanagariSyllables(text)) {
    const shaped = face.shaped ? shapeIds(face, syllable) : shapeWithoutFeatures(face, syllable);
    if (!shaped) return null;
    ids.push(...shaped);
  }
  return ids;
};

/**
 * What a shaper draws for one syllable with a program that has no Devanagari substitutions: each
 * letter's own glyph, with the i-matra moved in front of the syllable.
 */
const shapeWithoutFeatures = (face: RecoveryFace, syllable: string): number[] | null => {
  const ids: number[] = [];
  let matra: number | undefined;
  for (const character of syllable) {
    let id = 0;
    try { id = face.font.glyphForCodePoint(character.codePointAt(0)!).id; } catch { id = 0; }
    if (!id) return null;
    if (character === I_MATRA && matra === undefined) matra = id;
    else ids.push(id);
  }
  return matra === undefined ? ids : [matra, ...ids];
};

/**
 * The typed text of one word drawn as `glyphs`, or null unless it is proven: shaped again with
 * the same font program it must give the same glyphs. A word is the glyphs between two spaces.
 */
export const recoverWord = (face: RecoveryFace, glyphs: number[]): string | null => {
  if (glyphs.length === 0) return '';
  const key = glyphs.join(',');
  const cached = face.cache.get(key);
  if (cached !== undefined) return cached;
  let result: string | null = null;
  if (glyphs.every((glyph) => face.glyphParts.has(glyph))) {
    for (const candidate of typedOrders(face, glyphs)) {
      const normalized = candidate.normalize('NFC');
      // A program can draw \u0931 and \u0930 + nukta differently, though they are the same text.
      const decomposed = normalized.replace(/[\u0929\u0931\u0934]/gu, (letter) => letter.normalize('NFD'));
      if (sameIds(shapeBySyllable(face, normalized), glyphs)
        || (decomposed !== normalized && sameIds(shapeBySyllable(face, decomposed), glyphs))) {
        result = normalized;
        break;
      }
    }
  }
  face.cache.set(key, result);
  return result;
};

/** A composite (Type 0) font of the document with an embedded TrueType or OpenType program. */
export interface DocumentCompositeFont {
  /** BaseFont, as PDF.js reports it (subset prefix included). */
  baseFont: string;
  bytes: Uint8Array;
  /** CID to glyph id, two bytes each; null when the map is Identity. */
  cidToGid: Uint8Array | null;
  /** Glyph widths by CID in thousandths of an em, and the default for the rest. */
  widths: Map<number, number>;
  defaultWidth: number;
}

/** The glyph a CID draws. */
export const glyphForCid = (font: Pick<DocumentCompositeFont, 'cidToGid'>, cid: number): number => {
  if (!font.cidToGid) return cid;
  const offset = cid * 2;
  return offset + 1 < font.cidToGid.length ? (font.cidToGid[offset] << 8) | font.cidToGid[offset + 1] : 0;
};

/** Width entries of a CIDFont's /W array: `c [w1 w2 ...]` and `cFirst cLast w`. */
export const readCidWidths = (entries: number[] | Array<number | number[]>): Map<number, number> => {
  const widths = new Map<number, number>();
  for (let index = 0; index < entries.length;) {
    const first = entries[index];
    const next = entries[index + 1];
    if (typeof first !== 'number') break;
    if (Array.isArray(next)) {
      next.forEach((width, offset) => { if (Number.isFinite(width)) widths.set(first + offset, width); });
      index += 2;
    } else if (typeof next === 'number' && typeof entries[index + 2] === 'number') {
      const width = entries[index + 2] as number;
      for (let cid = first; cid <= next && cid - first < 0x10000; cid += 1) widths.set(cid, width);
      index += 3;
    } else break;
  }
  return widths;
};

const numberOf = (value: unknown): number | undefined => (value instanceof PDFNumber ? value.asNumber() : undefined);

/**
 * Every composite font of the document whose program fontkit can read: an embedded TrueType
 * (FontFile2) or OpenType (FontFile3 /OpenType) program, written with Identity-H codes so that a
 * code is its CID.
 */
export const readCompositeFonts = (pdf: PDFDocument): DocumentCompositeFont[] => {
  const fonts: DocumentCompositeFont[] = [];
  // pdf-lib hides its constructors, so the class is only used to test what an object is.
  const lookup = <T>(value: unknown, type: Function & { prototype: T }): T | undefined => {
    const resolved = pdf.context.lookup(value as any);
    return resolved instanceof type ? resolved as T : undefined;
  };
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict) || object.get(PDFName.of('Subtype')) !== PDFName.of('Type0')) continue;
    try {
      const encoding = object.get(PDFName.of('Encoding'));
      if (encoding !== PDFName.of('Identity-H')) continue;
      const baseFont = lookup(object.get(PDFName.of('BaseFont')), PDFName)?.decodeText();
      const descendants = lookup(object.get(PDFName.of('DescendantFonts')), PDFArray);
      const descendant = descendants && lookup(descendants.get(0), PDFDict);
      const descriptor = descendant && lookup(descendant.get(PDFName.of('FontDescriptor')), PDFDict);
      if (!baseFont || !descendant || !descriptor) continue;
      const fontFile3 = lookup(descriptor.get(PDFName.of('FontFile3')), PDFRawStream);
      const stream = lookup(descriptor.get(PDFName.of('FontFile2')), PDFRawStream)
        ?? (fontFile3?.dict.get(PDFName.of('Subtype')) === PDFName.of('OpenType') ? fontFile3 : undefined);
      if (!stream) continue;
      const map = descendant.get(PDFName.of('CIDToGIDMap'));
      const mapStream = lookup(map, PDFRawStream);
      if (map && !mapStream && map !== PDFName.of('Identity')) continue;
      const widthArray = lookup(descendant.get(PDFName.of('W')), PDFArray);
      const entries: Array<number | number[]> = [];
      widthArray?.asArray().forEach((entry) => {
        const resolved = pdf.context.lookup(entry);
        if (resolved instanceof PDFArray) entries.push(resolved.asArray().map((item) => numberOf(pdf.context.lookup(item)) ?? Number.NaN));
        else entries.push(numberOf(resolved) ?? Number.NaN);
      });
      fonts.push({
        baseFont,
        bytes: decodePDFRawStream(stream).decode(),
        cidToGid: mapStream ? decodePDFRawStream(mapStream).decode() : null,
        widths: readCidWidths(entries),
        defaultWidth: numberOf(pdf.context.lookup(descendant.get(PDFName.of('DW')))) ?? 1000,
      });
    } catch {
      // A font this reader cannot follow is simply not recovered.
    }
  }
  return fonts;
};

/**
 * Find the i-matra where the character map leaves it out. HarfBuzz subsets (Chrome, Google
 * Docs) keep only the characters drawn with their own glyph, and the i-matra is always drawn as
 * one of its variants, so its plain glyph is in the program but named nowhere.
 *
 * It is the only Devanagari sign drawn before the letter it follows, and that is what the test
 * uses: each glyph the unnamed variants are made from is tried as the i-matra, and a glyph is
 * accepted when shaping then proves words drawn with it (the shaper must move it in front of the
 * consonant and pick the same variant) while no other candidate proves any.
 */
export const learnPreBaseMatra = (
  create: () => RecoveryFontkitFont, base: RecoveryFace, words: number[][],
): RecoveryFace => {
  if (base.inferred.has(0x093f)) return base;
  try { if (base.font.glyphForCodePoint(0x093f).id) return base; } catch { return base; }
  const failing = words.filter((word) => word.some((glyph) => !base.glyphParts.has(glyph)));
  if (failing.length < 2) return base;
  const roots = new Set<number>();
  const rootOf = (glyph: number, depth = 0) => {
    const from = base.madeFrom.get(glyph);
    if (!from || depth > 4) { if (!base.glyphParts.has(glyph)) roots.add(glyph); return; }
    from.forEach((input) => rootOf(input, depth + 1));
  };
  failing.forEach((word) => word.filter((glyph) => !base.glyphParts.has(glyph)).forEach((glyph) => rootOf(glyph)));
  if (roots.size === 0 || roots.size > 16) return base;
  const trials = [...roots].map((glyph) => {
    let face: RecoveryFace | null = null;
    try { face = prepareRecoveryFace(create(), new Map([[0x093f, glyph]])); } catch { face = null; }
    const proven = face ? failing.filter((word) => recoverWord(face!, word) !== null).length : 0;
    return { face, proven };
  });
  const winners = trials.filter((trial) => trial.proven > 0);
  return winners.length === 1 && winners[0].proven >= 2 && winners[0].face ? winners[0].face : base;
};

/** The faces a PDF.js font may be: every same-named composite font whose widths fit. */
export interface RecoveryFont {
  faces: Array<{ face: RecoveryFace; font: DocumentCompositeFont }>;
}

const DEVANAGARI = /[\u0900-\u0963\u0966-\u097f]/u;

/**
 * The typed text of one word drawn in `font`, proven with every face it may be. Two same-named
 * subsets can number their glyphs differently, so a word counts only when all of them agree.
 */
const recoverWordIn = (font: RecoveryFont, codes: number[]): string | null => {
  let agreed: string | null = null;
  for (const { face, font: program } of font.faces) {
    const text = recoverWord(face, codes.map((code) => glyphForCid(program, code)));
    if (text === null || (agreed !== null && agreed !== text)) return null;
    agreed = text;
  }
  return agreed;
};

/** Gaps along the baseline, in ems, that still join two glyphs into one word. */
const WORD_GAP_MAX = 0.2;
const WORD_OVERLAP_MAX = 0.6;

/**
 * Words as the page draws them: glyphs of one font in drawing order, split at space glyphs and at
 * any gap or jump a word cannot have (a new line, a column, a tab).
 */
export const drawnWords = (
  glyphs: DrawnGlyph[],
  isSpace: (glyph: DrawnGlyph) => boolean = (glyph) => glyph.space,
): Array<{ first: number; last: number }> => {
  const words: Array<{ first: number; last: number }> = [];
  let current: { first: number; last: number } | null = null;
  glyphs.forEach((glyph, index) => {
    if (isSpace(glyph)) { current = null; return; }
    const previous = current ? glyphs[current.last] : undefined;
    const joins = previous && previous.font === glyph.font && previous.op <= glyph.op && (() => {
      const em = previous.em > 0 ? previous.em : Number.NaN;
      const along = ((glyph.x0 - previous.x1) * previous.dx + (glyph.y0 - previous.y1) * previous.dy) / em;
      const across = Math.abs((glyph.x0 - previous.x1) * -previous.dy + (glyph.y0 - previous.y1) * previous.dx) / em;
      return along <= WORD_GAP_MAX && along >= -WORD_OVERLAP_MAX && across < 0.2;
    })();
    if (current && joins) current.last = index;
    else { current = { first: index, last: index }; words.push(current); }
  });
  return words;
};

/**
 * Recover the Devanagari of a page's text items from the glyphs that draw them.
 *
 * Words are read from the glyphs (`drawnWords`) rather than from the items: PDF.js counts any
 * glyph whose text holds a non-spacing mark (a half form "\u0938\u094d", a vowel sign) as having no
 * width, so its items put false spaces inside words and can even hand a word's first glyph to the
 * line above. Each word that draws Devanagari, or glyphs the PDF gave no character, is read back
 * through the font program and proven by shaping. Its text then goes to the item that draws most
 * of it, and leaves any other; the false spaces inside it go. The item keeps what the PDF's own
 * map says as `sourceText`, which is how the save finds the text object again.
 *
 * An item with a word that does not prove keeps that word as it was and is marked 'unproven'.
 * `wrongMaps` lists the fonts whose own map read some proven word differently, or left a glyph
 * inside a word with no character or a space: their unproven words cannot be trusted either.
 */
export const recoverDrawnItems = (
  items: PositionedTextSource[],
  traces: Map<number, TextItemTrace>,
  glyphs: DrawnGlyph[],
  fontFor: (fontName: string) => RecoveryFont | null,
): { items: PositionedTextSource[]; wrongMaps: Set<string> } => {
  const wrongMaps = new Set<string>();
  // A damaged map can call a letter a space (Nirmala UI's \u0921 in a CBSE circular); the font
  // program says what the glyph really is.
  const words = drawnWords(glyphs, (glyph) => {
    if (!glyph.space) return false;
    const font = glyph.font && typeof glyph.code === 'number' ? fontFor(glyph.font) : null;
    const letters = font ? glyphText(font.faces[0].face, glyphForCid(font.faces[0].font, glyph.code!)) : undefined;
    return letters === undefined || /^\s*$/u.test(letters);
  });
  const wordOfGlyph = new Int32Array(glyphs.length).fill(-1);
  words.forEach((word, index) => { for (let glyph = word.first; glyph <= word.last; glyph += 1) wordOfGlyph[glyph] = index; });
  // The item characters each drawn word carries: item position to character indexes.
  const wordCharacters = words.map(() => new Map<number, Set<number>>());
  // How many of a word's glyphs each item draws.
  const wordGlyphs = words.map(() => new Map<number, number>());
  items.forEach((item, itemPosition) => {
    const trace = traces.get(item.itemIndex);
    if (!trace || trace.rebuilt || item.blank) return;
    trace.characters.forEach(({ first, last }, character) => {
      for (let glyph = first; glyph <= last && glyph < glyphs.length; glyph += 1) {
        const word = wordOfGlyph[glyph];
        if (word < 0) continue;
        const set = wordCharacters[word].get(itemPosition) ?? new Set<number>();
        set.add(character);
        wordCharacters[word].set(itemPosition, set);
        if (glyph === first) wordGlyphs[word].set(itemPosition, (wordGlyphs[word].get(itemPosition) ?? 0) + 1);
      }
    });
  });

  type Outcome = { text: string; said: string; item: number; characters: Map<number, Set<number>>; first: number; last: number };
  const outcomes: Outcome[] = [];
  const touched = new Map<number, { failed: boolean }>();
  words.forEach((word, wordIndex) => {
    const drawn = glyphs.slice(word.first, word.last + 1);
    if (!drawn.some((glyph) => DEVANAGARI.test(glyph.unicode) || glyph.unicode.trim() === '')) return;
    const fontName = drawn[0].font;
    const font = fontName ? fontFor(fontName) : null;
    if (!font) return;
    const characters = wordCharacters[wordIndex];
    const counts = wordGlyphs[wordIndex];
    if (characters.size === 0 || counts.size === 0) return;
    const item = [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
    const text = drawn.every((glyph) => typeof glyph.code === 'number') ? recoverWordIn(font, drawn.map((glyph) => glyph.code!)) : null;
    // A glyph the PDF names with nothing, or with a space though it is drawn inside a word, shows
    // the font's own map is incomplete: its words that do not prove cannot be trusted either.
    if (drawn.some((glyph) => glyph.unicode.trim() === '')) wrongMaps.add(fontName!);
    for (const position of characters.keys()) {
      const state = touched.get(position) ?? { failed: false };
      if (text === null) state.failed = true;
      touched.set(position, state);
    }
    if (text === null) return;
    const said = [...characters].map(([position, set]) => {
      const { text: itemText } = items[position];
      const trace = traces.get(items[position].itemIndex)!;
      return [...set].sort((a, b) => a - b).map((character) => itemText.slice(trace.characters[character].start, trace.characters[character].end)).join('');
    }).join('');
    if (said.normalize('NFC') !== text) wrongMaps.add(fontName!);
    outcomes.push({ text, said, item, characters, first: word.first, last: word.last });
  });

  // Rebuild each touched item: a proven word's characters give way to its text, written once in
  // the item that draws most of it; white space between two characters of one word goes.
  const replacements = new Map<number, Array<{ character: number; text: string | null }>>();
  for (const outcome of outcomes) {
    for (const [position, set] of outcome.characters) {
      const list = replacements.get(position) ?? [];
      const ordered = [...set].sort((a, b) => a - b);
      ordered.forEach((character, index) => list.push({
        character,
        text: position === outcome.item && index === 0 ? outcome.text : null,
      }));
      replacements.set(position, list);
    }
  }
  const recovered = items.map((item, position) => {
    const state = touched.get(position);
    if (!state) return item;
    const list = replacements.get(position);
    if (!list) return { ...item, devanagariGlyphs: 'unproven' as const };
    const trace = traces.get(item.itemIndex)!;
    const byCharacter = new Map(list.map((entry) => [entry.character, entry]));
    // Characters of one proven word, to find the false spaces between them.
    const wordOf = new Map<number, Outcome>();
    outcomes.forEach((outcome) => outcome.characters.get(position)?.forEach((character) => wordOf.set(character, outcome)));
    let text = '';
    let sourceText = '';
    let cursor = 0;
    trace.characters.forEach((character, index) => {
      const between = item.text.slice(cursor, character.start);
      const previousWord = index > 0 ? wordOf.get(index - 1) : undefined;
      const falseSpace = previousWord !== undefined && previousWord === wordOf.get(index) && /^\s+$/u.test(between);
      if (!falseSpace) text += between;
      const entry = byCharacter.get(index);
      const original = item.text.slice(character.start, character.end);
      text += entry ? entry.text ?? '' : original;
      // PDF.js sometimes puts the start of the next line in this item.
      // Keep its raw codes with the proven word, so removal can compare
      // the source inside the same box against the content stream.
      const word = wordOf.get(index);
      sourceText += between + (word && word.characters.size > 1 ? (entry?.text ? word.said : '') : original);
      cursor = character.end;
    });
    text += item.text.slice(cursor);
    sourceText += item.text.slice(cursor);
    return {
      ...item,
      ...drawnExtent(item, trace, outcomes.filter((outcome) => outcome.item === position), glyphs),
      text,
      ...(text !== sourceText ? { sourceText: item.sourceText ?? sourceText } : {}),
      devanagariGlyphs: state.failed ? 'unproven' as const : 'recovered' as const,
    };
  });
  return { items: mergeSplitWords(recovered, outcomes.map((outcome) => [...outcome.characters.keys()])), wrongMaps };
};

/**
 * An upright item's place, width and source box as its glyphs are drawn. PDF.js counts any glyph
 * whose text holds a non-spacing mark as having no width, so on a Devanagari line its items end
 * short of their last glyph and every later item starts too far back: lines then break apart
 * where they do not, and the save, which removes the original text by that box, finds the text
 * object running past it and refuses the paragraph. Only glyphs on the item's own line count
 * (PDF.js can hand it one from the next line).
 */
const drawnExtent = (
  item: PositionedTextSource,
  trace: TextItemTrace,
  owned: Array<{ first: number; last: number }>,
  glyphs: DrawnGlyph[],
): Partial<PositionedTextSource> => {
  const rect = item.sourcePdfRect;
  if (!rect || item.sourceTurn !== undefined) return {};
  const indexes = new Set<number>();
  trace.characters.forEach(({ first, last }) => { for (let index = first; index <= last; index += 1) indexes.add(index); });
  owned.forEach(({ first, last }) => { for (let index = first; index <= last; index += 1) indexes.add(index); });
  const baseline = rect[1];
  let start = Infinity;
  let end = -Infinity;
  for (const index of indexes) {
    const glyph = glyphs[index];
    if (!glyph || glyph.space || Math.abs(glyph.dy) > 0.02 || glyph.dx < 0.98 || !(glyph.em > 0)) continue;
    if (Math.abs(glyph.y0 - baseline) > glyph.em * 0.3) continue;
    start = Math.min(start, glyph.x0);
    end = Math.max(end, glyph.x0, glyph.x1);
  }
  if (!Number.isFinite(start) || !(end > start)) return {};
  const shift = start - rect[0];
  if (Math.abs(shift) < 0.01 && Math.abs(end - rect[2]) < 0.01) return {};
  return {
    x: item.x + shift * Math.cos(item.angle),
    y: item.y + shift * Math.sin(item.angle),
    width: Math.max(item.width, end - start),
    sourcePdfRect: [start, rect[1], Math.max(end, start + (rect[2] - rect[0])), rect[3]],
  };
};

/**
 * Put every item of a page that draws Devanagari where its glyphs are (see `drawnExtent`). The
 * blank items PDF.js puts between them were measured from the same lagging position, so each is
 * cut to the real gap beside it, or dropped where the placed items leave none; left as it was, a
 * blank wider than half an em reads as a gap between columns and splits the line.
 */
export const placeDrawnItems = (
  items: PositionedTextSource[],
  traces: Map<number, TextItemTrace>,
  glyphs: DrawnGlyph[],
): PositionedTextSource[] => {
  const placed = items.map((item) => {
    const trace = traces.get(item.itemIndex);
    if (!trace || trace.rebuilt || item.blank) return item;
    const extent = drawnExtent(item, trace, [], glyphs);
    return Object.keys(extent).length ? { ...item, ...extent } : item;
  });
  if (placed.every((item, index) => item === items[index])) return placed;
  const solid = placed.filter((item) => !item.blank).map((item) => ({ item, span: itemSpan(item) }));
  return placed.flatMap((item) => {
    if (!item.blank || item.sourceTurn !== undefined) return [item];
    const span = itemSpan(item);
    const line = solid.filter((other) => Math.abs(other.item.angle - item.angle) < 0.02
      && Math.abs(other.span.across - span.across) < Math.min(other.item.fontSize, item.fontSize) * 0.3);
    let start = span.start;
    let end = span.end;
    for (const { span: other } of line) {
      if (other.start <= start && other.end > start) start = other.end;
    }
    for (const { span: other } of line) {
      if (other.start >= start && other.start < end) end = other.start;
    }
    if (start === span.start && end === span.end) return [item];
    if (end - start <= 0.05) return [];
    const shift = start - span.start;
    const rect = item.sourcePdfRect;
    return [{
      ...item,
      x: item.x + shift * Math.cos(item.angle),
      y: item.y + shift * Math.sin(item.angle),
      width: end - start,
      ...(rect ? { sourcePdfRect: [rect[0] + shift, rect[1], rect[0] + shift + (end - start), rect[3]] as typeof rect } : {}),
    }];
  });
};

/** Where an item runs along its own baseline, and how far it sits across it. */
const itemSpan = (item: PositionedTextSource) => {
  const cos = Math.cos(item.angle);
  const sin = Math.sin(item.angle);
  const start = item.x * cos + item.y * sin;
  return { start, end: start + item.width, across: -item.x * sin + item.y * cos };
};

/**
 * Join items that one proven word is drawn across on the same line. Producers that place every
 * glyph (LibreOffice, Chrome) leave a word in several items; once the word's text is in one of
 * them, the others would be empty boxes that break the line apart. A word split across two lines
 * (PDF.js hands a half form at the start of a line to the line above) is not joined: its text has
 * already left the item it was drawn away from.
 */
const mergeSplitWords = (items: PositionedTextSource[], spans: number[][]): PositionedTextSource[] => {
  const parent = items.map((_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index])));
  for (const positions of spans) {
    for (let index = 1; index < positions.length; index += 1) {
      const a = items[positions[0]];
      const b = items[positions[index]];
      const [spanA, spanB] = [itemSpan(a), itemSpan(b)];
      const size = Math.min(a.fontSize, b.fontSize);
      const sameLine = Math.abs(a.angle - b.angle) < 0.02 && Math.abs(spanA.across - spanB.across) < size * 0.3
        && Math.max(spanA.start, spanB.start) - Math.min(spanA.end, spanB.end) < size * 0.5;
      if (sameLine) parent[find(positions[index])] = find(positions[0]);
    }
  }
  const groups = new Map<number, number[]>();
  items.forEach((_, index) => {
    const root = find(index);
    groups.set(root, [...(groups.get(root) ?? []), index]);
  });
  if ([...groups.values()].every((group) => group.length === 1)) return items;
  const merged: PositionedTextSource[] = [];
  items.forEach((item, index) => {
    const group = groups.get(find(index))!;
    if (group.length === 1) { merged.push(item); return; }
    if (group[0] !== index) return;
    const ordered = group.map((position) => items[position]).sort((a, b) => itemSpan(a).start - itemSpan(b).start);
    const first = ordered[0];
    const start = itemSpan(first).start;
    const end = Math.max(...ordered.map((part) => itemSpan(part).end));
    const rects = ordered.map((part) => part.sourcePdfRect).filter((rect): rect is NonNullable<typeof rect> => Boolean(rect));
    const text = ordered.map((part) => part.text).join('');
    const sourceText = ordered.map((part) => part.sourceText ?? part.text).join('');
    merged.push({
      ...first,
      text,
      sourceText: sourceText !== text ? sourceText : undefined,
      width: end - start,
      endsLine: ordered.some((part) => part.endsLine),
      ...(rects.length === ordered.length ? {
        sourcePdfRect: [
          Math.min(...rects.map((rect) => rect[0])), Math.min(...rects.map((rect) => rect[1])),
          Math.max(...rects.map((rect) => rect[2])), Math.max(...rects.map((rect) => rect[3])),
        ] as typeof rects[number],
      } : {}),
      devanagariGlyphs: ordered.some((part) => part.devanagariGlyphs === 'unproven') ? 'unproven' : 'recovered',
    });
  });
  return merged;
};

/**
 * Glyphs of a page that recovery would read: Devanagari, or drawn with no character at all by a
 * composite font (two-byte codes; a simple Latin font's unnamed symbol never needs this).
 */
export const pageNeedsRecovery = (glyphs: DrawnGlyph[]) => glyphs.some((glyph) => typeof glyph.code === 'number'
  && (DEVANAGARI.test(glyph.unicode) || (glyph.unicode === '' && !glyph.space && glyph.code > 0xff)));

/** The page draws Devanagari: by its text, or by unnamed glyphs of a font that has Devanagari. */
export const pageDrawsDevanagari = (glyphs: DrawnGlyph[], fontFor: (fontName: string) => RecoveryFont | null) => glyphs.some((glyph) => (
  DEVANAGARI.test(glyph.unicode)
  || (glyph.unicode === '' && !glyph.space && typeof glyph.code === 'number' && glyph.code > 0xff && Boolean(glyph.font && fontFor(glyph.font)))
));

type Fontkit = { create: (bytes: Uint8Array) => RecoveryFontkitFont };

export interface DocumentRecovery {
  fonts: DocumentCompositeFont[];
  faces: Map<DocumentCompositeFont, RecoveryFace | null>;
  /** Fonts whose missing i-matra has been looked for (see `learnPreBaseMatra`). */
  learnt: Set<DocumentCompositeFont>;
  fontkit: Fontkit;
}

const documentRecoveries = new WeakMap<object, Promise<DocumentRecovery | null>>();

/**
 * The document's composite fonts, read once per open document. PDF.js keeps only what it needs to
 * draw a font, without its substitution table, so the original programs are read from the file.
 */
export const documentRecovery = (pdfDoc: { getData: () => Promise<Uint8Array> }): Promise<DocumentRecovery | null> => {
  let pending = documentRecoveries.get(pdfDoc);
  if (!pending) {
    pending = (async () => {
      const [bytes, fontkit] = await Promise.all([pdfDoc.getData(), importFontkit<Fontkit>()]);
      const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
      return { fonts: readCompositeFonts(pdf), faces: new Map(), learnt: new Set<DocumentCompositeFont>(), fontkit };
    })().catch(() => null);
    documentRecoveries.set(pdfDoc, pending);
  }
  return pending;
};

/**
 * The recovery faces for one PDF.js font: the composite fonts with its name (subset prefix and
 * all) whose widths agree with every glyph the page draws in it.
 */
export const recoveryFontFor = (
  recovery: DocumentRecovery, baseFont: string, drawn: DrawnGlyph[],
): RecoveryFont | null => {
  const candidates = recovery.fonts.filter((font) => font.baseFont === baseFont && drawn.every((glyph) => (
    typeof glyph.code === 'number' && typeof glyph.width === 'number'
    && Math.abs((font.widths.get(glyph.code) ?? font.defaultWidth) - glyph.width) < 0.6
  )));
  const faces = candidates.flatMap((font) => {
    if (!recovery.faces.has(font)) {
      let face: RecoveryFace | null = null;
      try {
        const created = createFontFace(recovery.fontkit, font.bytes);
        face = created ? prepareRecoveryFace(created as any) : null;
      } catch { face = null; }
      recovery.faces.set(font, face);
    }
    let face = recovery.faces.get(font);
    if (face && !recovery.learnt.has(font)) {
      // Learnt from the words of the first page that needs it, then kept for the document.
      const words = drawnWords(drawn as DrawnGlyph[]).map(({ first, last }) => drawn.slice(first, last + 1)
        .map((glyph) => glyphForCid(font, glyph.code!)));
      const learnt = learnPreBaseMatra(() => createFontFace(recovery.fontkit, font.bytes) as any, face, words);
      if (learnt !== face || words.some((word) => word.some((glyph) => !face!.glyphParts.has(glyph)))) {
        recovery.learnt.add(font);
        recovery.faces.set(font, learnt);
        face = learnt;
      }
    }
    return face ? [{ face, font }] : [];
  });
  return faces.length && faces.length === candidates.length ? { faces } : null;
};
