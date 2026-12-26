import { PDFHexString, type PDFFont } from 'pdf-lib';

/** One embedded face and the code points it has glyphs for. */
export interface WordFace {
  font: PDFFont;
  has(codePoint: number): boolean;
}

export interface WordTextRun {
  face: WordFace;
  text: string;
}

const isSpace = (character: string) => /\s/u.test(character);

/**
 * Word to PDF draws each character with the first face that has it: Noto Sans Latin first, then
 * the Latin Extended, Cyrillic, Greek and Vietnamese subsets the document needs. Polish, Turkish
 * and Russian were refused when only the Latin subset was embedded (review N-21, part 2).
 * A space stays in the run it is in, so words are not split into extra runs.
 */
export const splitWordRuns = (text: string, faces: readonly WordFace[]): WordTextRun[] => {
  const runs: WordTextRun[] = [];
  for (const character of Array.from(text)) {
    const last = runs[runs.length - 1];
    const codePoint = character.codePointAt(0)!;
    const face = isSpace(character) && last
      ? last.face
      : faces.find((candidate) => candidate.has(codePoint)) ?? faces[0];
    if (last && last.face === face) last.text += character;
    else runs.push({ face, text: character });
  }
  return runs;
};

/**
 * A line's words, each with the space behind it. Nothing in these faces changes its shape across a
 * space, so a word is shaped once, however often the document says it: shaping whole lines, again
 * with every word that wrapping adds and once more to draw them, was nearly all of the work.
 */
const wordsOf = (text: string) => text.match(/[^ ]* |[^ ]+$/g) ?? [];

/** Measures a line by adding up its words. */
export const createWordMeasurer = (faces: readonly WordFace[], size: number) => {
  const widths = new Map<string, number>();
  return (text: string) => {
    let total = 0;
    for (const word of wordsOf(text)) {
      let width = widths.get(word);
      if (width === undefined) {
        width = splitWordRuns(word, faces).reduce((sum, run) => sum + run.face.font.widthOfTextAtSize(run.text, size), 0);
        widths.set(word, width);
      }
      total += width;
    }
    return total;
  };
};

/** Makes a face write its text word by word. */
export const writeByWord = (font: PDFFont) => {
  const shape = font.encodeText.bind(font);
  const written = new Map<string, string>();
  font.encodeText = (text) => PDFHexString.of(wordsOf(text).map((word) => {
    let glyphs = written.get(word);
    if (glyphs === undefined) {
      glyphs = shape(word).asString();
      written.set(word, glyphs);
    }
    return glyphs;
  }).join(''));
  return font;
};

/** The characters (at most six) no face can draw, so the refusal can name them. */
export const uncoveredCharacters = (texts: readonly string[], covered: (codePoint: number) => boolean) => {
  const missing = new Set<string>();
  for (const text of texts) {
    for (const character of Array.from(text)) {
      if (isSpace(character)) continue;
      if (!covered(character.codePointAt(0)!)) missing.add(character);
      if (missing.size >= 6) return [...missing];
    }
  }
  return [...missing];
};
