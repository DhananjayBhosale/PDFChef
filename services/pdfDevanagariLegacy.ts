/**
 * Legacy Hindi fonts (Kruti Dev, DevLys) store Devanagari as Latin codes in the Remington
 * typewriter layout: "dk;kZy;" is कार्यालय. The codes are in drawn order, so the i-matra comes
 * before its consonant and the reph after its syllable. This module turns such text into Unicode.
 *
 * The code table is the one the widely published "Kruti Dev 010 to Unicode" converters use; the
 * reordering here is by whole consonant cluster (those converters move the reph over one letter
 * only, which misplaces it on conjuncts such as र्त्य).
 *
 * Nothing here reads a PDF: callers pass the text of one run or line drawn in one legacy font.
 */

/** 'walkman-chanakya' has a converter (the Kruti Dev table with a few changes); 'chanakya' and 'other' have none. */
export type LegacyDevanagariFamily = 'krutidev' | 'walkman-chanakya' | 'chanakya' | 'other';

const KRUTI_DEV_NAME = /kruti[\s_-]*dev|dev[\s_-]*lys|krishna[\s_-]*(?:\d|wide|bold)|^kd\d{3}/i;
const CHANAKYA_NAME = /chanakya|chankya/i;
const OTHER_LEGACY_NAME = /shusha|shivaji|agra(?:\b|[-_\d])|aps[-_ ]?dv|akruti|shree[-_ ]?dev|shree[-_ ]?lipi|dv[-_ ]?tt|dvb[-_ ]?tt|chandini|bhartiya[-_ ]?hindi|naidunia|nai[-_ ]?dunia|richa|walkman|yogesh(?!.*dvot)|^raj\d\d|kiran|amar[-_ ]?ujala|jagran|4c[-_ ]?gandhi|susha|hemant|aakriti|ankit/i;

/** The legacy family a font name belongs to, or null for an ordinary font. Subset prefixes are ignored. */
export const legacyDevanagariFamily = (fontName: string): LegacyDevanagariFamily | null => {
  const name = fontName.replace(/^[A-Z]{6}\+/, '');
  if (KRUTI_DEV_NAME.test(name)) return 'krutidev';
  if (/walkman[\s_-]*chanakya/i.test(name)) return 'walkman-chanakya';
  if (CHANAKYA_NAME.test(name)) return 'chanakya';
  if (OTHER_LEGACY_NAME.test(name)) return 'other';
  return null;
};

/** Private markers kept through the code table: the i-matra drawn before its cluster, and the reph. */
const PRE_I = String.fromCharCode(0xe000);
const REPH = String.fromCharCode(0xe001);
/** The i-matra drawn with an anusvara, with a reph, and with both (Kruti Dev has one code for each). */
const PRE_I_ANUSVARA = String.fromCharCode(0xe002);
const PRE_I_REPH = String.fromCharCode(0xe003);
const PRE_I_REPH_ANUSVARA = String.fromCharCode(0xe004);
const PRE_BASE: Record<string, { before: string; after: string }> = {
  [PRE_I]: { before: '', after: '\u093f' },
  [PRE_I_ANUSVARA]: { before: '', after: '\u093f\u0902' },
  [PRE_I_REPH]: { before: '\u0930\u094d', after: '\u093f' },
  [PRE_I_REPH_ANUSVARA]: { before: '\u0930\u094d', after: '\u093f\u0902' },
};

/**
 * Kruti Dev 010 / DevLys 010 code to Unicode. A half form is its consonant with a virama; the
 * stem `k` (ा) after a half form completes the consonant ("[k" is ख), which `convert` does once
 * for all of them.
 */
const KRUTI_DEV: Record<string, string> = {
  // lower case
  a: 'ं', b: 'इ', c: 'ब', d: 'क', e: 'म', f: PRE_I, g: 'ह', h: 'ी', i: 'प', j: 'र', k: 'ा', l: 'स', m: 'उ',
  n: 'द', o: 'व', p: 'च', q: 'ु', r: 'त', s: 'े', t: 'ज', u: 'न', v: 'अ', w: 'ू', x: 'ग', y: 'ल', z: '्र',
  // upper case
  A: '।', B: 'ठ', C: 'ब्', D: 'क्', E: 'म्', F: 'थ्', G: 'ळ', H: 'भ्', I: 'प्', J: 'श्र', K: 'ज्ञ', L: 'स्', M: 'ड',
  N: 'छ', O: 'व्', P: 'च्', Q: 'फ', R: 'त्', S: 'ै', T: 'ज्', U: 'न्', V: 'ट', W: 'ॅ', X: 'ग्', Y: 'ल्', Z: REPH,
  // keys
  '`': 'ृ', '~': '्', '@': '/', '#': 'रु', $: '+', '%': 'ः', '^': '\u2018', '&': '-', '*': '\u2019', '(': ';', ')': 'द्ध',
  '-': '.', _: 'ऋ', '=': 'त्र', '+': '़', '[': 'ख्', '{': 'क्ष्', ']': ',', '}': 'द्व', '\\': '?', '|': 'द्य',
  ';': 'य', ':': 'रू', "'": 'श्', '"': 'ष्', ',': 'ए', '<': 'ढ', '.': 'ण्', '>': 'झ', '/': 'ध्', '?': 'घ्',
  // Windows-1252 upper half
  '\u201a': 'ॉ', '\u0192': '१', '\u201e': '२', '\u2026': '३', '\u2020': '४', '\u2021': '५', '\u02c6': '६',
  '\u2030': '७', '\u0160': '८', '\u2039': '९', '\u00e5': '०', '\u0152': '॰', '\u00f1': '॰',
  // Word's smart quotes. In real bulletins the double ones always draw the half sha; the single
  // ones draw the half sha in some copies of the font and the half ssa in others (UNCERTAIN_CODES).
  '\u2018': 'ष्', '\u2019': 'ष्', '\u201c': 'श्', '\u201d': 'श्', '\u2022': 'ऽ', '\u00b7': 'ऽ', '\u2219': 'ऽ',
  '\u2013': 'दृ', '\u2014': 'कृ', '\u00d1': 'कृ', '\u2122': 'न्न्', '\u00e9': 'न्न', '\u00a1': 'ँ', '\u00a5': 'ञ',
  '\u00aa': '्र', '\u00ab': 'त्र्', '\u00b3': 'ङ', '\u00b6': 'फ्', '\u00b8': 'य्', '\u00ba': 'ह्',
  '\u00bc': '(', '\u00bd': ')', '\u00be': '=', '\u00bf': '{', '\u00c0': '}', '\u00de': '\u201c', '\u00df': '\u201d',
  '\u00c1': 'प्र', '\u00e7': 'प्र', '\u00c3': 'ई', '\u00c4': 'घ', '\u00c5': 'ऊ',
  '\u00c6': PRE_I_REPH, '\u00c7': PRE_I_ANUSVARA, '\u00c9': PRE_I_REPH_ANUSVARA, '\u00c8': 'ीं', '\u00ca': 'ी' + REPH,
  '\u00b1': REPH + 'ं',
  '\u00cb': 'ध्', '\u00e8': 'ध्', '\u00cc': 'द्द', '\u00ed': 'द्द', '\u00cd': 'ट्ट', '\u00ea': 'ट्ट', '\u00ce': 'ट्ठ', '\u00eb': 'ट्ठ',
  '\u00cf': 'ड्ड', '\u00ec': 'ड्ड', '\u00d4': 'ड्ढ', '\u00ef': 'ड्ढ', '\u00d2': 'भ', '\u00d3': '्य', '\u00ee': '्य',
  '\u00d6': 'झ्', '\u00f7': 'झ्', '\u00d8': 'क्र', '\u00d9': 'त्त्', '\u00dc': 'श्', '\u00dd': 'फ्र',
  '\u00e0': 'ह्न', '\u00e1': 'ह्य', '\u00e2': 'हृ', '\u00e3': 'ह्म', '\u00e4': 'क्त', '\u00e6': 'द्र', '\u00f4': 'क्क',
  '\u00b5': '-',
  '\u0178': 'त्त्',
};

/** Walkman-Chanakya's `Q`: the hook that turns the letter before it into another (see `CHANAKYA_HOOKED`). */
const HOOK = String.fromCharCode(0xe005);
const CHANAKYA_HOOKED: Record<string, string> = { '\u0935': '\u0915', '\u092a': '\u092b', '\u0909': '\u090a' };

/**
 * Walkman-Chanakya 905 (NCERT textbooks) where it differs from Kruti Dev, read off two NCERT files
 * against OCR: ka, pha and uu are va, pa and u followed by a hook (`osQ` is \u0915\u0947); `/` is the whole dha and
 * `=` the half tra; the curly quotes and the bar have other glyphs.
 */
const WALKMAN_CHANAKYA: Record<string, string> = {
  ...KRUTI_DEV,
  Q: HOOK, '/': '\u0927', '=': '\u0924\u094d\u0930\u094d', '\u201d': '\u091c\u093c\u094d', '\u00af': PRE_I_ANUSVARA, '\u00c9': '\u0939\u094d\u0928',
  '\u00b8': '\u201d', '\u00b6': '\u201c', '\u00bc': '\u0926\u094d\u0927', '(': '(', ')': ')', '\u00f0': '\u094d\u091f',
};

// In NCERT this is part of मुफ़्त, not the Kruti Dev ligature फ्र.
delete WALKMAN_CHANAKYA['Ý'];

// Only these codes have known drawings in the NCERT 905 samples. Keep
// the wider table for reading and exact replay, never for new spellings.
const WALKMAN_DRAW_CODES = new Set(
  "!\"#%&'()*+,-./12345678:;<=>?@ABCDEFHIJKLMNOPQRSTUVXYZ[\\]^`abcdefghijklmnopqrstuvwxyz{}¡¯±µ¶¸¼¾ÉÙÜè”",
);

/** Codes that different copies of the font draw differently: the word they are in is never proven. */
const UNCERTAIN_CODES = new Set(['\u2018', '\u2019']);

/** Codes longer than one character, tried first. */
const KRUTI_DEV_PAIRS: Array<[string, string]> = [
  ['b\u00b1', 'ईं'],
  ['bZ', 'ई'],
  ['~j', '्र'],
];

const isConsonant = (char: string | undefined) => !!char && /[क-हक़-य़ॸ-ॿ]/u.test(char);
const NUKTA = '़';
const VIRAMA = '्';
const AFTER_BASE = /[ऀ-ःऺ-़ा-ौॎॏॕ-ॗॢॣ]/u;

/** Where the consonant cluster that starts at `start` ends (exclusive), or `start` when none does. */
const clusterEnd = (chars: string[], start: number): number => {
  let index = start;
  if (!isConsonant(chars[index])) return start;
  for (;;) {
    index += 1;
    if (chars[index] === NUKTA) index += 1;
    if (chars[index] === VIRAMA && isConsonant(chars[index + 1])) { index += 1; continue; }
    return index;
  }
};

/** Where the consonant cluster that ends just before `end` starts, or `end` when none does. */
const clusterStart = (chars: string[], end: number): number => {
  let index = end;
  for (;;) {
    let probe = index - 1;
    if (chars[probe] === NUKTA) probe -= 1;
    if (!isConsonant(chars[probe])) return index;
    index = probe;
    if (chars[index - 1] === VIRAMA && isConsonant(chars[chars[index - 2] === NUKTA ? index - 3 : index - 2])) { index -= 1; continue; }
    return index;
  }
};

/**
 * Drawn order to typed order: the i-matra goes after the cluster it was drawn before, and the
 * reph (ra + virama) in front of the syllable it was drawn after. Shared with glyph learning,
 * whose glyph streams are in drawn order too.
 */
export const reorderDrawnDevanagari = (drawn: string): string => {
  let chars = [...drawn];
  // A half form and the stem that completes it are one consonant.
  chars = [...chars.join('').replace(/्ा/gu, '').replace(/़्/gu, '़्')];
  for (let index = 0; index < chars.length; index += 1) {
    const preBase = PRE_BASE[chars[index]];
    if (!preBase) continue;
    const end = clusterEnd(chars, index + 1);
    // With no consonant after it the sign stays where it is, and the word is not well formed.
    chars.splice(end, 0, ...preBase.after);
    chars.splice(index, 1, ...preBase.before);
    index += [...preBase.before].length - 1;
  }
  for (let index = 0; index < chars.length; index += 1) {
    if (chars[index] !== REPH) continue;
    if (chars[index - 1] === REPH) { chars.splice(index, 1); index -= 1; continue; }
    let end = index;
    while (end > 0 && chars[end - 1] !== NUKTA && AFTER_BASE.test(chars[end - 1])) end -= 1;
    const start = clusterStart(chars, end);
    chars.splice(index, 1);
    chars.splice(start, 0, 'र', VIRAMA);
    index += 1;
  }
  let text = chars.join('');
  // A vowel sign is typed before the anusvara or chandrabindu that sits on it, and a sign struck
  // twice draws as one.
  for (let pass = 0; pass < 4; pass += 1) {
    const next = text.replace(/([\u0901\u0902])([\u093e-\u094c])/gu, '$2$1').replace(/([\u0901\u0902\u093e-\u094c])\1+/gu, '$1');
    if (next === text) break;
    text = next;
  }
  return text
    .replace(/\u093e\u0947/gu, '\u094b').replace(/\u093e\u0948/gu, '\u094c').replace(/\u093e\u0945/gu, '\u0949')
    .replace(/\u0905\u093e/gu, '\u0906').replace(/\u0905\u094b/gu, '\u0913').replace(/\u0905\u094c/gu, '\u0914').replace(/\u0905\u0949/gu, '\u0911')
    .replace(/\u0906\u0945/gu, '\u0911').replace(/\u0906\u0947/gu, '\u0913').replace(/\u0906\u0948/gu, '\u0914').replace(/\u090f\u0947/gu, '\u0910');
};

export const DRAWN_PRE_BASE_I = PRE_I;
export const DRAWN_REPH = REPH;

export interface LegacyConversion {
  text: string;
  /** Codes the table does not know, in order of first appearance. A caller should not trust the word they are in. */
  unknown: string[];
  /** Converted words that hold a code read by a guess (see UNCERTAIN_CODES). */
  uncertainWords: string[];
}

const convertWithTable = (legacy: string, table: Record<string, string>): LegacyConversion => {
  const unknown: string[] = [];
  let mapped = '';
  for (let index = 0; index < legacy.length;) {
    const pair = KRUTI_DEV_PAIRS.find(([code]) => legacy.startsWith(code, index));
    if (pair) { mapped += pair[1]; index += pair[0].length; continue; }
    const char = legacy[index];
    const known = table[char];
    if (known !== undefined) mapped += known;
    else {
      mapped += char;
      if (!/[\s\d!\u00a0\u00ad]/u.test(char) && !unknown.includes(char)) unknown.push(char);
    }
    index += 1;
  }
  // The hook changes the letter before it, across any signs drawn between them.
  mapped = mapped.replace(/([\u0935\u092a\u0909])((?:[\u0901-\u0903\u093c\u093e-\u094c]|\u094d\u0930)*)\ue005/gu, (_all, base: string, signs: string) => CHANAKYA_HOOKED[base] + signs);
  // The markers never cross a space: each word is put in typed order by itself.
  const text = mapped.split(/(\s+)/u).map((part) => (/\s/u.test(part) ? part : reorderDrawnDevanagari(part))).join('');
  const uncertainWords = legacy.split(/\s+/u).filter((word) => [...word].some((char) => UNCERTAIN_CODES.has(char)))
    .map((word) => reorderDrawnDevanagari([...word].map((char) => table[char] ?? char).join('')));
  return { text, unknown, uncertainWords };
};

export const krutiDevToUnicodeDetailed = (legacy: string): LegacyConversion => convertWithTable(legacy, KRUTI_DEV);

/** Walkman-Chanakya 905 codes to Unicode (measured on NCERT textbook pages only). */
export const walkmanChanakyaToUnicodeDetailed = (legacy: string): LegacyConversion => convertWithTable(legacy, WALKMAN_CHANAKYA);

export const krutiDevToUnicode = (legacy: string): string => krutiDevToUnicodeDetailed(legacy).text;

const SYLLABLE = /(?:[क-हक़-य़ॸ-ॿ]़?(?:्[क-हक़-य़ॸ-ॿ]़?)*|[ऄ-औॠॡॲ-ॷ])[ऺऻा-ौॎॏॕ-ॗॢॣ]?[ऀ-ः]{0,2}्?/gu;

/** Every Devanagari letter of the word belongs to a well-formed syllable (no stray vowel sign, virama or marker). */
export const isWellFormedDevanagariWord = (word: string): boolean => {
  if (/[\ue000-\ue00f]/u.test(word)) return false;
  const rest = word.replace(SYLLABLE, '');
  return !/[ऀ-ॣ॰-ॿ]/u.test(rest);
};

const COMMON_KRUTI_DEV_WORDS = new Set([
  'ds', 'dk', 'dh', 'gS', 'gSa', 'esa', 'ls', 'dks', 'ij', 'vkSj', 'us', 'fd', 'Hkh', 'ugha', 'rFkk', 'fy,', 'Fkk', 'Fks', 'gks',
  'dj', ';g', 'bl', ',d', 'fd;k', 'x;k', 'tks', 'rks', 'gh', ';k', ',oa', 'vius', 'lkFk', 'ckn', 'fnu', 'jgs', 'jgk', 'jgh',
  'x,', 'dqN', 'vc', 'tk', 'fn;k', 'djus', 'gksxk', 'ugh', 'gq,', 'dgk', 'os', 'og', 'mUgksaus', 'ljdkj', 'jkT;', 'izns\'k',
]);

/**
 * How much a text looks like Kruti Dev codes read as Latin, 0 to 1: the share of its words that
 * are common Kruti Dev spellings or have a code no English word has inside it (; [ { ' " / = `
 * ~ | or a capital after a lower-case letter). English text scores near 0; Kruti Dev text above 0.5.
 * Use it for fonts whose name says nothing (a renamed subset), on at least a line of text.
 */
export const krutiDevLikelihood = (text: string): number => {
  const words = text.split(/\s+/u).filter((word) => /[A-Za-z]/.test(word));
  if (words.length < 4) return 0;
  let hits = 0;
  let common = 0;
  for (const word of words) {
    if (COMMON_KRUTI_DEV_WORDS.has(word)) { hits += 1; common += 1; }
    else if (/[a-z][A-Z][a-z]|[A-Za-z][;\[{'"/=`~|}\]<>?+^\\][A-Za-z]|^[;\[{'"/=|<>?][a-z]|[a-z][;\[{'"=|]$|[\u00c0-\u00ff\u0192\u2026\u2020\u2021\u2030]/u.test(word)) hits += 1;
  }
  // Hindi's little words (ds, dk, esa, gS ...) are one word in six of real text. Without them the odd
  // codes are something else: a signature line ("DN: c=IN, o=..."), or another script's legacy font.
  if (common === 0 || (words.length >= 25 && common / words.length < 0.04)) return 0;
  return hits / words.length;
};

export interface LegacyRunResult {
  family: LegacyDevanagariFamily;
  /** Unicode text, or null when this family has no converter (Chanakya and the rest) or a code is unknown. */
  text: string | null;
  /** True when every word is well-formed Devanagari, so the paragraph may be offered for editing. */
  proven: boolean;
  unknown: string[];
}

/**
 * The Unicode text of one run drawn in `fontName`, or null when the font is not a legacy one.
 * A font with an unhelpful name is treated as Kruti Dev when `krutiDevLikelihood` of the run (or
 * of `context`, the text of the whole page in that font) is at least 0.5.
 */
export const convertLegacyDevanagariRun = (text: string, fontName: string, context = text): LegacyRunResult | null => {
  let family = legacyDevanagariFamily(fontName);
  if (!family) {
    if (/[ऀ-ॿ]/u.test(context) || krutiDevLikelihood(context) < 0.5) return null;
    family = 'krutidev';
  }
  if (family !== 'krutidev' && family !== 'walkman-chanakya') return { family, text: null, proven: false, unknown: [] };
  const converted = family === 'krutidev' ? krutiDevToUnicodeDetailed(text) : walkmanChanakyaToUnicodeDetailed(text);
  const proven = converted.unknown.length === 0 && converted.uncertainWords.length === 0
    && converted.text.split(/\s+/u).every(isWellFormedDevanagariWord);
  return { family, text: converted.unknown.length ? null : converted.text, proven, unknown: converted.unknown };
};

/** Return a spelling only if the same table reads it back exactly. A subset
 * can have several spellings of a letter, or none. Never emit an absent code. */
export function encodeLegacyDevanagari(
  text: string, family: 'krutidev' | 'walkman-chanakya', available?: ReadonlySet<string>,
): string | null {
  const table = family === 'krutidev' ? KRUTI_DEV : WALKMAN_CHANAKYA;
  const codes = new Map<string, string>();
  const usable = (code: string) => (!available || available.has(code))
    && (family !== 'walkman-chanakya' || WALKMAN_DRAW_CODES.has(code));
  const add = (unicode: string, legacy: string) => {
    if (!codes.has(unicode) && [...legacy].every(usable)) codes.set(unicode, legacy);
  };
  for (const [code, drawn] of Object.entries(table)) {
    if (!UNCERTAIN_CODES.has(code) && drawn !== HOOK) add(drawn, code);
  }
  for (const [code, value] of KRUTI_DEV_PAIRS) add(value, code);
  // A vertical stem completes ख् etc. It cannot restore the missing hook of क्, फ् or ह्.
  for (const [half, code] of codes) {
    if (half.endsWith(VIRAMA) && !['क्', 'फ्', 'ह्'].includes(half)) add(half.slice(0, -1), code + 'k');
  }
  for (const [sign, code] of Object.entries({ आ: 'vk', ओ: 'vks', औ: 'vkS', ऑ: 'vkW', ऐ: ',s', 'ो': 'ks', 'ौ': 'kS', 'ॉ': 'kW' })) add(sign, code);
  if (family === 'walkman-chanakya') {
    add('क', 'oQ'); add('फ', 'iQ'); add('ऊ', 'mQ');
  }
  // Move short i before its entire conjunct and reph after the vowel.
  const drawn = text.replace(SYLLABLE, syllable => {
    const reph = /^र्[क-हक़-य़ॸ-ॿ]/u.test(syllable);
    let body = reph ? syllable.slice(2) : syllable;
    if (body.includes('ि')) {
      const combined = reph ? PRE_I_REPH_ANUSVARA : PRE_I_ANUSVARA;
      if (body.endsWith('िं') && codes.has(combined)) return combined + body.slice(0, -2);
      if (reph && codes.has(PRE_I_REPH)) return PRE_I_REPH + body.replace('ि', '');
      body = PRE_I + body.replace('ि', '');
    }
    if (reph && body.endsWith('ं') && codes.has(REPH + 'ं')) return body.slice(0, -1) + REPH + 'ं';
    return body + (reph ? REPH : '');
  });
  let result = '';
  for (let i = 0; i < drawn.length;) {
    // A half form is only for joining the next consonant. Never let it
    // consume a final halant or the virama of a following rakar.
    let length = Math.min(4, drawn.length - i);
    while (length) {
      const key = drawn.slice(i, i + length);
      const next = drawn[i + length];
      // The attached ya hooks a straight stem, turning व into क and प into फ.
      // Try an explicit halant and ya instead when the half form is absent.
      if (key === '्य' && !'टठडढदछह'.includes(drawn[i - 1])) { length--; continue; }
      if (codes.has(key) && !(key.length > 1 && key.endsWith(VIRAMA)
        && (!isConsonant(next) || next === 'र'))) break;
      length--;
    }
    // Keep a dedicated ligature when available. Otherwise use the
    // full base and its attaching sign, never a separate full ra.
    if (drawn.startsWith('्र', i) && i > 0) {
      // श्र and त्र need the dedicated form matched above (including त्र् + k).
      if ('शत'.includes(drawn[i - 1])) return null;
      const sign = 'टठडढछ'.includes(drawn[i - 1]) ? 'ª' : 'z';
      if (!usable(sign)) return null;
      result += sign;
      i += 2;
      continue;
    }
    if (length) {
      result += codes.get(drawn.slice(i, i + length));
      i += length;
    } else if (/[\s\d!]/u.test(drawn[i]) && (!available || available.has(drawn[i]))) result += drawn[i++];
    else return null;
  }
  const decoded = convertLegacyDevanagariRun(result, family === 'krutidev' ? 'Kruti Dev' : 'Walkman-Chanakya');
  return decoded?.proven && decoded.text === text ? result : null;
}

// Both legacy families use k for the vertical ा. Its top is the headline,
// and the two straight sides at half height give the stroke weight.
export type StemFace = {
  unitsPerEm: number;
  glyphForCodePoint: (code: number) => {
    id: number; bbox: { maxY: number }; path: { commands: { command: string; args: number[] }[] };
  };
};

export function measureDevanagariStem(face: StemFace, code: number) {
  try {
    const glyph = face.glyphForCodePoint(code);
    if (!glyph.id) return;
    const top = glyph.bbox.maxY;
    const height = top / face.unitsPerEm;
    if (!(height >= 0.35 && height <= 0.9)) return;
    const sides: number[] = [];
    let x = 0, y = 0, startX = 0, startY = 0;
    for (const { command, args } of glyph.path.commands) {
      if (command === 'moveTo') [startX, startY] = args;
      // A curve's end point is its last pair; the pairs before it are control points.
      const [endX, endY] = command === 'closePath' ? [startX, startY] : args.slice(-2);
      if ((command === 'lineTo' || command === 'closePath') && (y < top / 2) !== (endY < top / 2)) {
        sides.push(x + (endX - x) * (top / 2 - y) / (endY - y));
      }
      x = endX;
      y = endY;
    }
    const weight = sides.length === 2 ? Math.abs(sides[1] - sides[0]) / top : undefined;
    return { height, weight };
  } catch {
    // A damaged or incomplete subset should not prevent text extraction.
    return;
  }
}

export interface LegacyPageFont {
  stem?: ReturnType<typeof measureDevanagariStem>;
  name: string;
  family: 'krutidev' | 'walkman-chanakya';
  /** Only characters actually seen in this page's subset can be replayed. */
  glyphs: Map<string, { code: number; composite: boolean; width: number }>;
  words: Map<string, string>;
  provenCodes: Set<string>;
}

export function legacyPageFonts(
  glyphs: readonly Pick<import('./pdfTextBlocks').DrawnGlyph, 'font' | 'unicode' | 'width' | 'code'>[],
  fontObject: (key: string) => { name?: string; composite?: boolean } | undefined,
) {
  const fonts = new Map<string, LegacyPageFont>();
  const seen = new Set<string>();
  const ambiguous = new Map<LegacyPageFont, Set<string>>();
  const byName = new Map<string, LegacyPageFont>();
  for (const g of glyphs) {
    if (!g.font) continue;
    if (!seen.has(g.font)) {
      seen.add(g.font);
      const name = fontObject(g.font)?.name ?? '';
      const family = legacyDevanagariFamily(name);
      if (family !== 'krutidev' && family !== 'walkman-chanakya') continue;
      if (family === 'krutidev' && !/(?:kruti[ _-]*dev|dev[ _-]*lys)[ _-]*010(?!\d)/i.test(name)) continue;
      if (family === 'walkman-chanakya' && !/chanakya[ _-]*905(?!\d)/i.test(name)) continue;
      // Word can put a single word in both the simple and Identity-H
      // resources of the same embedded font.
      const font = byName.get(name) ?? { name, family, glyphs: new Map(), words: new Map(), provenCodes: new Set<string>() };
      fonts.set(g.font, font);
      byName.set(name, font);
    }
    const font = fonts.get(g.font);
    if (!font || g.unicode === '\u00ad' || g.code == null || g.width == null || g.unicode.length !== 1 || ambiguous.get(font)?.has(g.unicode)) continue;
    const composite = Boolean(fontObject(g.font)?.composite);
    if (!Number.isInteger(g.code) || g.code < 0 || g.code > (composite ? 65535 : 255) || !Number.isFinite(g.width)) continue;
    const previous = font.glyphs.get(g.unicode);
    if (!previous) font.glyphs.set(g.unicode, { code: g.code, composite, width: g.width });
    else if (previous.code !== g.code || previous.composite !== composite || previous.width !== g.width) {
      // The text layer does not tell us which of the two glyphs to use.
      const conflicts = ambiguous.get(font) ?? new Set<string>();
      conflicts.add(g.unicode);
      ambiguous.set(font, conflicts);
      font.glyphs.delete(g.unicode);
    }
  }
  return fonts;
}

/** Read across adjacent runs, retaining every source rectangle and original
 * string for the writer's independent check. A word is accepted as a whole. */
export function readLegacyBlocks(
  blocks: import('./pdfTextBlocks').PdfTextBlock[], fonts: Map<string, LegacyPageFont>,
  glyphs: readonly import('./pdfTextBlocks').DrawnGlyph[] = [],
) {
  for (const block of blocks) {
    for (const line of block.lines) {
      const runs = line.runs;
      for (let i = 0; i < runs.length;) {
        const first = runs[i++];
        const font = fonts.get(first.fontKey);
        if (!font || first.hidden) continue;
        const start = i - 1;
        while (i < runs.length && !runs[i].hidden && fonts.get(runs[i].fontKey) === font) i++;
        const group = runs.slice(start, i);
        const raw = group.map(r => r.text).join('');
        if (!raw.trim()) continue;
        const left = runs[start - 1]?.text ?? '', right = runs[i]?.text ?? '';
        const split = (/\S$/u.test(left) && /^\S/u.test(raw)) || (/\S$/u.test(raw) && /^\S/u.test(right));
        const words = raw.split(/(\s+)/u);
        const decoded = words.map(word => {
          if (!word.trim()) return word;
          const result = convertLegacyDevanagariRun(word, font.name);
          if (!result?.proven || result.text == null || [...word].some(c => !font.glyphs.has(c))) return null;
          return result.text;
        });
        const inks = new Set(group.flatMap(run => run.sourceInks ?? []).filter(Boolean));
        if (split || /[ऀ-ॿ]/u.test(raw) || decoded.includes(null) || inks.size > 1 || group.some(run => run.fontSize !== first.fontSize)) {
          first.overprinted = true;
          continue;
        }
        words.forEach((word, index) => {
          if (!word.trim()) return;
          font.words.set(decoded[index]!, word);
          for (const code of word) font.provenCodes.add(code);
        });
        // Keep empty continuations as deletion targets. No font or style
        // boundary may split an i-matra from its following consonant.
        for (const run of group) {
          run.sourceText ??= run.text;
          run.text = '';
          run.devanagariGlyphs = 'recovered';
          run.verifiedRedraw = true;
        }
        first.text = decoded.join('');
        // Raw positions no longer match. In particular a former space
        // can now be a vowel sign. Keep the one proven ink on the word.
        if (inks.size === 1) first.sourceInks = Array(first.charStart + first.text.length).fill([...inks][0]);
      }
      line.text = runs.map(run => run.text).join('');
    }
    block.text = block.lines.map(line => line.text).join('\n');
  }
  // A second edit sees the searchable Unicode line. Reuse its visible
  // legacy face only when its visible words match. Decode the actual
  // spelling: the original may have used a different ligature, and a
  // Unicode fallback between two proven words has no legacy spelling.
  // PDF.js rounds drawing coordinates to floats but keeps text positions
  // as doubles. Compare them to one hundredth of a point.
  const rowKey = (key: string, x: number, y: number, text: string) => [key, x.toFixed(2), y.toFixed(2), text].join(':');
  const previous = new Map<string, string>();
  for (let i = 0; i < glyphs.length;) {
    const start = i, first = glyphs[i++];
    const font = first.font && fonts.get(first.font);
    if (!font || first.unicode !== '\u00ad' || first.invisible) continue;
    while (glyphs[i]?.unicode === '\u00ad' && !glyphs[i].invisible) i++;
    const end = i, hidden = glyphs[i];
    if (!hidden?.invisible || !hidden.font || hidden.x0 !== first.x0 || hidden.y0 !== first.y0) continue;
    while (i < glyphs.length && glyphs[i].op === hidden.op) i++;
    const text = glyphs.slice(end, i).map(g => g.unicode).join('');
    const visible = glyphs.slice(start, end);
    const codes = new Map<string, string>();
    for (const [char, glyph] of font.glyphs) {
      const key = glyph.code + '/' + glyph.width;
      codes.set(key, codes.has(key) ? '' : char);
    }
    // null denotes an entire Unicode word. Never learn any of its codes.
    const words: Array<string | null> = [''];
    let valid = true;
    for (const g of visible) {
      const face = fonts.get(g.font!);
      const index = words.length - 1;
      if (!face) {
        if (words[index]) { valid = false; break; }
        words[index] = null;
        continue;
      }
      const code = codes.get(g.code + '/' + g.width);
      if (face !== font || !code) { valid = false; break; }
      if (code === ' ') words.push('');
      else if (words[index] === null) { valid = false; break; }
      else words[index] += code;
    }
    const logical = text.split(' ');
    if (!valid || logical.length !== words.length || !words.every((word, index) => {
      if (word === null) return Boolean(logical[index]);
      const decoded = convertLegacyDevanagariRun(word, font.name);
      return decoded?.proven && decoded.text === logical[index];
    })) continue;
    words.forEach((word, index) => {
      if (!word) return;
      font.words.set(logical[index], word);
      for (const code of word) font.provenCodes.add(code);
    });
    previous.set(rowKey(hidden.font, hidden.x0, hidden.y0, text), first.font!);
  }
  for (const block of blocks) {
    for (const line of block.lines) for (const run of line.runs) {
      if (!run.sourcePdfRect || run.hidden) continue;
      const [x, y] = run.sourcePdfRect;
      const key = previous.get(rowKey(run.fontKey, x, y, run.text));
      if (key) {
        run.fontKey = key;
        run.devanagariGlyphs = 'recovered';
      }
    }
  }
}

export function legacyGlyphs(text: string, font: LegacyPageFont) {
  const available = font.provenCodes;
  const glyphs = [];
  for (const word of text.split(/(\s+)/u)) {
    if (!word) continue;
    const codes = !word.trim() ? word : font.words.get(word) ?? encodeLegacyDevanagari(word, font.family, available);
    if (!codes) return null;
    for (const code of codes) {
      const glyph = font.glyphs.get(code);
      if (!glyph) return null;
      glyphs.push(glyph);
    }
  }
  return glyphs;
}
