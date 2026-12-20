/**
 * Ligatures a PDF's text map names by their first letter.
 *
 * Some producers write a ToUnicode map that reads an "fl" ligature as "f", so the text layer says
 * "Butterfy" while the page shows "Butterfly". A redraw writes what the text layer says, and the
 * word loses a letter. The glyph's own name, in the program PDF.js keeps for drawing, still says
 * "fl"; this module reads those names and says which character codes are ligatures misread.
 *
 * PDF.js gives every glyph of a simple font a Private Use code, in ascending order of the
 * character codes, and its program maps those codes to the glyphs. That order is checked against
 * the plain letters before any name is believed: unless nearly every letter's glyph is named after
 * the letter itself, nothing is changed.
 */

const LIGATURES: Record<string, string> = {
  ff: 'ff', fi: 'fi', fl: 'fl', ffi: 'ffi', ffl: 'ffl', ft: 'ft', st: 'st',
  uniFB00: 'ff', uniFB01: 'fi', uniFB02: 'fl', uniFB03: 'ffi', uniFB04: 'ffl', uniFB05: 'ft', uniFB06: 'st',
};

/** What a ligature glyph's name spells: "fl", "f_l", "uniFB02" and "f_f_i.alt" alike. */
export const ligatureExpansion = (name: string | undefined): string | null => {
  if (!name) return null;
  const base = name.split('.')[0];
  if (LIGATURES[base]) return LIGATURES[base];
  if (/^[A-Za-z](?:_[A-Za-z])+$/.test(base)) return base.replace(/_/g, '');
  return null;
};

/**
 * Character codes whose glyph is a ligature the text map reads as one letter, with the letters
 * the glyph really draws. `nameOfCode` gives the glyph name PDF.js's program has for a code's
 * Private Use slot; `codes` are the font's codes in ascending order (its text map's keys).
 */
export const misreadLigatures = (
  textOf: (code: number) => string | undefined,
  codes: number[],
  nameOfCode: (code: number, rank: number) => string | undefined,
): Map<number, string> => {
  const misread = new Map<number, string>();
  // The order is only trusted when it puts nearly every plain letter on a glyph named after it.
  // A code without a text map entry (code 0, often) may or may not hold a slot, so the slots are
  // tried a step or two either way and the reading that names the letters wins.
  let names: Array<string | undefined> = [];
  let best = 0;
  let letters = 0;
  for (const shift of [0, 1, -1, 2, -2]) {
    const candidate = codes.map((code, rank) => nameOfCode(code, rank + shift));
    let count = 0;
    let named = 0;
    codes.forEach((code, rank) => {
      const text = textOf(code);
      if (!text || !/^[A-Za-z]$/.test(text)) return;
      count += 1;
      if (candidate[rank] === text) named += 1;
    });
    letters = count;
    if (named > best) {
      best = named;
      names = candidate;
    }
  }
  if (letters < 4 || best < letters * 0.8) return misread;
  codes.forEach((code, rank) => {
    const text = textOf(code);
    const expansion = ligatureExpansion(names[rank]);
    if (text && expansion && expansion.length > 1 && text.length === 1 && expansion.startsWith(text)) {
      misread.set(code, expansion);
    }
  });
  return misread;
};

type Face = { glyphForCodePoint: (codePoint: number) => { name?: string } | null };

/** misreadLigatures for a PDF.js font record (`commonObjs` with fontExtraProperties). */
export const misreadLigaturesInFont = (
  font: { toUnicode?: unknown; data?: unknown; isType3Font?: boolean } | undefined,
  createFace: (data: Uint8Array) => Face | null,
): Map<number, string> => {
  const map = (font?.toUnicode as { _map?: unknown } | undefined)?._map;
  if (!font || font.isType3Font || !map || typeof map !== 'object' || !font.data) return new Map();
  const codes = Object.keys(map as object).map(Number).filter((code) => Number.isInteger(code) && code >= 0)
    .sort((first, second) => first - second);
  if (codes.length === 0 || codes[codes.length - 1] > 255) return new Map();
  let face: Face | null = null;
  try {
    face = createFace(font.data instanceof Uint8Array ? font.data : new Uint8Array(font.data as ArrayBuffer));
  } catch {
    return new Map();
  }
  if (!face) return new Map();
  const textOf = (code: number) => {
    const value = (map as Record<number, unknown>)[code];
    return typeof value === 'string' ? value : undefined;
  };
  return misreadLigatures(textOf, codes, (_code, rank) => {
    if (rank < 0) return undefined;
    try {
      return face!.glyphForCodePoint(0xe000 + rank)?.name;
    } catch {
      return undefined;
    }
  });
};
