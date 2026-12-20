/**
 * Glyph learning for Devanagari fonts whose program names nothing (no character map and no
 * substitution table, or a character map without substitutions): what each glyph stands for is
 * learnt from the document itself, by lining up the glyphs of every drawn word with the same
 * word read by OCR from the rendered page.
 *
 * A glyph is accepted only when many words agree on it. A word is then read back from its glyphs
 * alone (so an OCR slip in that one word does not matter) and put in typed order.
 *
 * Nothing here reads a PDF or runs OCR: callers pass words as glyph keys plus the OCR text.
 */
import { DRAWN_PRE_BASE_I, DRAWN_REPH, isWellFormedDevanagariWord, reorderDrawnDevanagari } from './pdfDevanagariLegacy.ts';

/** One drawn word: its glyphs in drawn order (any stable key, such as `font:code`) and what OCR read there. */
export interface AlignedWord {
  glyphs: string[];
  text: string;
  /** OCR confidence, 0 to 100, when known. Words under `minConfidence` teach nothing. */
  confidence?: number;
}

export interface LearnedGlyph {
  /** The letters the glyph draws, in drawn order (may hold the pre-base i-matra and reph markers). */
  text: string;
  votes: number;
  /** Share of this glyph's votes that agree with `text`. */
  share: number;
}

export interface GlyphLearningOptions {
  /** Words that must agree before a glyph is accepted. */
  minVotes?: number;
  /** Share of a glyph's votes that must agree. */
  minShare?: number;
  minConfidence?: number;
  rounds?: number;
  /**
   * Glyphs the font itself names (a character map without substitutions names the plain letters
   * and vowel signs), as drawn text: see `drawnTextOfLetters`. They are taken as given, so the
   * words only have to teach the conjunct glyphs.
   */
  known?: Map<string, string>;
}

/** A letter or sign from a font's character map as the learner writes it: the i-matra becomes the pre-base marker. */
export const drawnTextOfLetters = (text: string): string => text.replace(/\u093f/gu, DRAWN_PRE_BASE_I);

const CONSONANT = /[क-हक़-य़ॸ-ॿ]/u;
const MATRA = /[ऺऻा-ौॎॏॕ-ॗॢॣ]/u;
const MODIFIER = /[ऀ-ः॑-॔]/u;
const NUKTA = '़';
const VIRAMA = '्';
const RA = 'र';

/**
 * A typed word as the pieces a font draws, in drawn order: the i-matra before its cluster, a half
 * form as consonant + virama, a ra under or beside its consonant as virama + ra, the reph (ra +
 * virama typed first) after its syllable. Joining the pieces and calling `reorderDrawnDevanagari`
 * gives the word back. `rephBeforeMatras` puts the reph straight after the consonants, as some
 * producers draw it; the default is after the vowel signs.
 */
export const drawnPieces = (word: string, rephBeforeMatras = false): string[] => {
  const chars = [...word.normalize('NFC')];
  const pieces: string[] = [];
  for (let index = 0; index < chars.length;) {
    if (!CONSONANT.test(chars[index])) { pieces.push(chars[index]); index += 1; continue; }
    const consonants: string[] = [];
    let halant = false;
    for (;;) {
      let consonant = chars[index];
      index += 1;
      if (chars[index] === NUKTA) { consonant += NUKTA; index += 1; }
      consonants.push(consonant);
      if (chars[index] !== VIRAMA) break;
      index += 1;
      if (!CONSONANT.test(chars[index] ?? '')) { halant = true; break; }
    }
    const reph = consonants.length > 1 && consonants[0] === RA;
    if (reph) consonants.shift();
    const cluster = consonants.map((consonant, at) => {
      const last = at === consonants.length - 1;
      if (at > 0 && consonant === RA) return VIRAMA + RA + (last ? '' : VIRAMA);
      return consonant + (!last && consonants[at + 1] !== RA ? VIRAMA : '');
    });
    if (halant) cluster[cluster.length - 1] += VIRAMA;
    const matras: string[] = [];
    let preBase = false;
    while (index < chars.length && MATRA.test(chars[index])) {
      if (chars[index] === 'ि') preBase = true; else matras.push(chars[index]);
      index += 1;
    }
    const modifiers: string[] = [];
    while (index < chars.length && MODIFIER.test(chars[index])) { modifiers.push(chars[index]); index += 1; }
    if (preBase) pieces.push(DRAWN_PRE_BASE_I);
    pieces.push(...cluster);
    if (reph && rephBeforeMatras) pieces.push(DRAWN_REPH);
    pieces.push(...matras);
    if (reph && !rephBeforeMatras) pieces.push(DRAWN_REPH);
    pieces.push(...modifiers);
  }
  return pieces;
};

const MAX_PIECES_PER_GLYPH = 4;
type Votes = Map<string, Map<string, number>>;

const pieceScore = (votes: Votes, glyph: string, text: string, length: number): number => {
  const seen = votes.get(glyph);
  if (!seen) return Math.log(0.05) * length;
  let total = 0;
  for (const count of seen.values()) total += count;
  return Math.log(((seen.get(text) ?? 0) + 0.01) / (total + 1));
};

/**
 * The best way to hand the pieces, in order, to the glyphs (each glyph one to four pieces), or
 * null when there is none or two ways score the same.
 */
const assign = (votes: Votes, glyphs: string[], pieces: string[]): { texts: string[]; score: number } | null => {
  const n = glyphs.length;
  const m = pieces.length;
  if (n === 0 || n > m || m > n * MAX_PIECES_PER_GLYPH) return null;
  // best[i][j]: glyphs[0..i) take pieces[0..j).
  const best: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(-Infinity));
  const ways: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const from: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(-1));
  best[0][0] = 0;
  ways[0][0] = 1;
  for (let i = 1; i <= n; i += 1) {
    for (let j = i; j <= m - (n - i); j += 1) {
      for (let take = 1; take <= MAX_PIECES_PER_GLYPH && take <= j; take += 1) {
        const before = best[i - 1][j - take];
        if (before === -Infinity) continue;
        const score = before + pieceScore(votes, glyphs[i - 1], pieces.slice(j - take, j).join(''), take);
        if (score > best[i][j] + 1e-9) { best[i][j] = score; ways[i][j] = ways[i - 1][j - take]; from[i][j] = take; }
        else if (Math.abs(score - best[i][j]) <= 1e-9) ways[i][j] += ways[i - 1][j - take];
      }
    }
  }
  if (best[n][m] === -Infinity || ways[n][m] !== 1) return null;
  const texts: string[] = [];
  for (let i = n, j = m; i > 0; i -= 1) {
    const take = from[i][j];
    texts.unshift(pieces.slice(j - take, j).join(''));
    j -= take;
  }
  return { texts, score: best[n][m] };
};

/**
 * Learn what each glyph draws from words aligned with OCR. The first round can only use words
 * with one piece per glyph; each later round uses what the round before learnt to split the
 * words that draw a conjunct as one glyph. Returns every glyph seen with its votes; use
 * `acceptedGlyphs` for the ones with consistent evidence.
 */
export const learnGlyphs = (words: AlignedWord[], options: GlyphLearningOptions = {}): Map<string, LearnedGlyph> => {
  const minConfidence = options.minConfidence ?? 60;
  const usable = words.filter((word) => word.glyphs.length > 0 && word.text.length > 0 && (word.confidence ?? 100) >= minConfidence);
  const prepared = usable.map((word) => ({
    glyphs: word.glyphs,
    variants: /र्[क-हक़-य़]/u.test(word.text)
      ? [drawnPieces(word.text), drawnPieces(word.text, true)]
      : [drawnPieces(word.text)],
  }));
  let votes: Votes = new Map([...(options.known ?? [])].map(([glyph, text]) => [glyph, new Map([[text, 1000]])]));
  for (let round = 0; round < (options.rounds ?? 5); round += 1) {
    const next: Votes = new Map();
    for (const word of prepared) {
      let chosen: { texts: string[]; score: number } | null = null;
      for (const pieces of word.variants) {
        const candidate = assign(votes, word.glyphs, pieces);
        if (candidate && (!chosen || candidate.score > chosen.score + 1e-9)) chosen = candidate;
      }
      if (!chosen) continue;
      chosen.texts.forEach((text, at) => {
        let seen = next.get(word.glyphs[at]);
        if (!seen) { seen = new Map(); next.set(word.glyphs[at], seen); }
        seen.set(text, (seen.get(text) ?? 0) + 1);
      });
    }
    for (const [glyph, text] of options.known ?? []) next.set(glyph, new Map([[text, 1000]]));
    votes = next;
  }
  const learned = new Map<string, LearnedGlyph>();
  for (const [glyph, seen] of votes) {
    let total = 0;
    let top = '';
    let topVotes = 0;
    for (const [text, count] of seen) {
      total += count;
      if (count > topVotes) { top = text; topVotes = count; }
    }
    learned.set(glyph, { text: top, votes: topVotes, share: topVotes / total });
  }
  return learned;
};

/**
 * The glyphs with consistent evidence: at least `minVotes` words (3) and `minShare` of them agreeing
 * (0.8: Tesseract reads one vowel sign for another in about one word in seven, so 0.9 refuses the
 * commonest signs; on the four files whose fonts give the answer, 0.8 read 2,292 of 2,292 words right).
 */
export const acceptedGlyphs = (learned: Map<string, LearnedGlyph>, options: GlyphLearningOptions = {}): Map<string, string> => {
  const accepted = new Map<string, string>();
  for (const [glyph, entry] of learned) {
    if (entry.votes >= (options.minVotes ?? 3) && entry.share >= (options.minShare ?? 0.8)) accepted.set(glyph, entry.text);
  }
  return accepted;
};

/**
 * A word read from its glyphs alone, in typed order; null when a glyph was not accepted or the
 * result is not well-formed Devanagari (a sign that some glyph was learnt wrong).
 */
export const readLearnedWord = (accepted: Map<string, string>, glyphs: string[]): string | null => {
  let drawn = '';
  for (const glyph of glyphs) {
    const text = accepted.get(glyph);
    if (text === undefined) return null;
    drawn += text;
  }
  const typed = reorderDrawnDevanagari(drawn).normalize('NFC');
  return isWellFormedDevanagariWord(typed) ? typed : null;
};

export interface LearnedWordProof {
  text: string;
  /** 'ocr': OCR read the same word independently. 'glyphs': read from accepted glyphs only (OCR differed or was missing). */
  proof: 'ocr' | 'glyphs';
}

/** `readLearnedWord` plus how strongly the word is proven. Offer a paragraph for editing only when every word has proof 'ocr', or accept 'glyphs' too at a higher `minVotes`. */
export const proveLearnedWord = (accepted: Map<string, string>, word: AlignedWord): LearnedWordProof | null => {
  const text = readLearnedWord(accepted, word.glyphs);
  if (text === null) return null;
  return { text, proof: text === word.text.normalize('NFC') ? 'ocr' : 'glyphs' };
};

export interface StandInAgreement {
  /** Accepted glyphs the reference font also names. */
  compared: number;
  /** Those it names with the same letters. */
  agreed: number;
}

/**
 * Whether a full copy of a font can stand in for an embedded subset that lost its tables. Word,
 * Acrobat and Corel keep the font's own glyph ids as CIDs, so glyph N of the subset is glyph N of
 * the full font; the learnt glyphs test that for this document. `nameOf` gives the letters the
 * reference font's own tables name a glyph key with (typed order, as `glyphText` returns them),
 * or undefined. When `standInFits`, the reference font's tables can prove words by reshaping, as
 * for a font that kept them.
 */
export const standInAgreement = (accepted: Map<string, string>, nameOf: (glyph: string) => string | undefined): StandInAgreement => {
  let compared = 0;
  let agreed = 0;
  for (const [glyph, drawn] of accepted) {
    const named = nameOf(glyph);
    if (named === undefined) continue;
    compared += 1;
    const typed = drawn.split(DRAWN_PRE_BASE_I).join('\u093f').split(DRAWN_REPH).join('\u0930\u094d');
    if (typed.normalize('NFC') === named.normalize('NFC')) agreed += 1;
  }
  return { compared, agreed };
};

/** At least 20 learnt glyphs to compare, and no more than one in thirty-three named differently. */
export const standInFits = ({ compared, agreed }: StandInAgreement): boolean => compared >= 20 && agreed / compared >= 0.97;
