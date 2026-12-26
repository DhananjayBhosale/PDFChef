import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import 'regenerator-runtime/runtime.js';
import fontkitModule from '@pdf-lib/fontkit';
import {
  devanagariSyllables,
  drawnWords,
  glyphForCid,
  layoutBySyllable,
  learnPreBaseMatra,
  prepareRecoveryFace,
  readCidWidths,
  recoverDrawnItems,
  recoverWord,
  type RecoveryFont,
  type RecoveryFontkitFont,
} from '../../services/pdfDevanagariRecovery.ts';
import type { DrawnGlyph, PositionedTextSource, TextItemTrace } from '../../services/pdfTextBlocks.ts';

const fontkit = ((fontkitModule as any).default ?? fontkitModule) as { create: (bytes: Uint8Array) => RecoveryFontkitFont };
const bytes = (name: string) => new Uint8Array(readFileSync(new URL(`../../assets/fonts/pdf-edit/${name}`, import.meta.url)));
const mukta = bytes('Mukta-Regular.ttf');
const martel = bytes('Martel-Regular.ttf');

/** A fresh font whose character map leaves out `hidden`, the way Word's and Chrome's subsets do. */
const subsetLike = (program: Uint8Array, hidden: number[] = []): RecoveryFontkitFont => {
  const font = fontkit.create(program);
  const processor = font._cmapProcessor!;
  const lookup = processor.lookup.bind(processor);
  processor.lookup = (codePoint: number, selector?: number) => (hidden.includes(codePoint) ? 0 : lookup(codePoint, selector));
  return {
    numGlyphs: font.numGlyphs,
    characterSet: font.characterSet.filter((codePoint) => !hidden.includes(codePoint)),
    glyphForCodePoint: (codePoint) => font.glyphForCodePoint(codePoint),
    layout: (text) => font.layout(text),
    GSUB: font.GSUB,
    _cmapProcessor: processor,
  };
};

/** What Word draws for a word: each syllable shaped on its own, in the order it is seen. */
const drawn = (font: RecoveryFontkitFont, word: string) => devanagariSyllables(word)
  .flatMap((syllable) => font.layout(syllable).glyphs.map((glyph) => glyph.id));

const WORDS = ['जिल्हा', 'निर्णय', 'विद्यार्थी', 'तंत्रशास्त्र', 'कार्यालय', 'स्थापन', 'शिक्षा', 'मुंबई', 'प्रक्रिया', 'धर्म', 'दिनांक:', 'क्रमांक'];

test('syllables are split as a shaper sees them', () => {
  assert.deepEqual(devanagariSyllables('निर्णय'), ['नि', 'र्ण', 'य']);
  assert.deepEqual(devanagariSyllables('स्त्र'), ['स्त्र']);
  assert.deepEqual(devanagariSyllables('स्तर्'), ['स्त', 'र्']);
  assert.deepEqual(devanagariSyllables('क्ष.2'), ['क्ष', '.', '2']);
});

test('a syllable is shaped one time for each font, and the text comes out the same', () => {
  const text = `${WORDS.join(' ')} (Form 12), ${WORDS.join(' ')}`;
  for (const program of [mukta, martel]) {
    const font = fontkit.create(program);
    const asked: string[] = [];
    const face = { layout: (chunk: string) => { asked.push(chunk); return font.layout(chunk) as { glyphs: { id: number }[]; positions: { xAdvance: number }[] }; } };
    const read = (shaped: ReturnType<typeof face.layout>) => [shaped.glyphs.map(({ id }) => id), shaped.positions.map(({ xAdvance }) => xAdvance)];
    // A font object of its own each time knows nothing yet.
    const fresh = () => read(layoutBySyllable({ layout: (chunk: string) => face.layout(chunk) }, text));
    const expected = fresh();
    assert.deepEqual(read(layoutBySyllable(face, text)), expected);
    asked.length = 0;
    assert.deepEqual(read(layoutBySyllable(face, text)), expected);
    assert.deepEqual(asked.filter((chunk) => /[\u0900-\u097f]/u.test(chunk)), []);
  }
});

test('words are read back from the glyphs a font draws, and proven by shaping again', () => {
  for (const program of [mukta, martel]) {
    const face = prepareRecoveryFace(fontkit.create(program))!;
    assert.ok(face && face.shaped);
    for (const word of WORDS) {
      assert.equal(recoverWord(face, drawn(face.font, word)), word.normalize('NFC'), word);
    }
  }
});

test('the virama and nukta are found from the substitutions when the character map leaves them out', () => {
  const face = prepareRecoveryFace(subsetLike(mukta, [0x094d, 0x093c]))!;
  const full = fontkit.create(mukta);
  assert.equal(face.inferred.get(0x094d), full.glyphForCodePoint(0x094d).id);
  assert.equal(face.inferred.get(0x093c), full.glyphForCodePoint(0x093c).id);
  for (const word of ['तंत्रशास्त्र', 'विद्यार्थी', 'प्रक्रिया', 'क़िला']) {
    assert.equal(recoverWord(face, drawn(full, word)), word.normalize('NFC'), word);
  }
});

test('the drawn order is never accepted as typed text, and glyphs no word makes are refused', () => {
  const face = prepareRecoveryFace(fontkit.create(mukta))!;
  const glyphs = drawn(face.font, 'जिल्हा');
  // Drawn [ि, ज, ...]: the visual order would read "िजल्हा".
  assert.notEqual(recoverWord(face, glyphs), 'िजल्हा');
  assert.equal(recoverWord(face, [...glyphs].reverse()), null);
  assert.equal(recoverWord(face, [glyphs[0], glyphs[0], glyphs[1]]), null);
  // A glyph the font cannot name.
  assert.equal(recoverWord(face, [face.font.numGlyphs - 1, 999999]), null);
});

test('a font with no Devanagari substitutions is proven by moving the i-matra in front of its syllable', () => {
  const face = prepareRecoveryFace(fontkit.create(mukta))!;
  // The same program, treated as one without substitutions (LibreOffice's FreeSans subsets).
  const plain = { ...face, shaped: false, cache: new Map() };
  const ids = (text: string) => [...text].map((character) => face.font.glyphForCodePoint(character.codePointAt(0)!).id);
  // "बिजली" drawn as each letter's own glyph, the i-matra first.
  const glyphs = [...ids('ि'), ...ids('ब'), ...ids('जली')];
  assert.equal(recoverWord(plain, glyphs), 'बिजली');
  // With an explicit virama the i-matra goes after the whole cluster: "व्यक्ति" drawn व ् य ि क ् त.
  assert.equal(recoverWord(plain, [...ids('व्य'), ...ids('ि'), ...ids('क्त')]), 'व्यक्ति');
});

test('an i-matra left out of the map is learnt only when it alone proves the words', () => {
  const full = fontkit.create(mukta);
  const base = prepareRecoveryFace(subsetLike(mukta, [0x093f]))!;
  const words = ['जिल्हा', 'निकाल', 'शिक्षा', 'दिनांक'].map((word) => drawn(full, word));
  assert.equal(recoverWord(base, words[0]), null);
  const learnt = learnPreBaseMatra(() => subsetLike(mukta, [0x093f]), base, words);
  assert.notEqual(learnt, base);
  assert.equal(learnt.inferred.get(0x093f), full.glyphForCodePoint(0x093f).id);
  assert.equal(recoverWord(learnt, words[0]), 'जिल्हा');
  // One word is not enough evidence.
  assert.equal(learnPreBaseMatra(() => subsetLike(mukta, [0x093f]), base, words.slice(0, 1)), base);
});

test('CID widths read both forms of the /W array', () => {
  const widths = readCidWidths([3, [250, 300], 10, 12, 500]);
  assert.deepEqual([...widths], [[3, 250], [4, 300], [10, 500], [11, 500], [12, 500]]);
  assert.equal(glyphForCid({ cidToGid: null }, 77), 77);
  assert.equal(glyphForCid({ cidToGid: Uint8Array.of(0, 0, 0x01, 0x02) }, 1), 0x102);
});

/** Glyphs as the page draws them: one font, left to right, a space glyph between words. */
const page = (font: RecoveryFontkitFont, words: string[], toUnicode: (id: number, index: number) => string) => {
  const glyphs: DrawnGlyph[] = [];
  let x = 0;
  words.forEach((word, wordIndex) => {
    if (wordIndex > 0) {
      glyphs.push({ unicode: ' ', space: true, op: 1, x0: x, y0: 700, x1: x + 3, y1: 700, em: 12, dx: 1, dy: 0, invisible: false, code: 3, font: 'F1', width: 250 });
      x += 3;
    }
    drawn(font, word).forEach((id) => {
      const index = glyphs.length;
      glyphs.push({ unicode: toUnicode(id, index), space: false, op: 1, x0: x, y0: 700, x1: x + 6, y1: 700, em: 12, dx: 1, dy: 0, invisible: false, code: id, font: 'F1', width: 500 });
      x += 6;
    });
  });
  return glyphs;
};

const itemOf = (text: string, glyphs: DrawnGlyph[]): { item: PositionedTextSource; trace: TextItemTrace } => {
  const characters: TextItemTrace['characters'] = [];
  let position = 0;
  glyphs.forEach((glyph, index) => {
    if (glyph.space) { position += 1; return; }
    for (const character of glyph.unicode) {
      characters.push({ start: position, end: position + character.length, first: index, last: index });
      position += character.length;
    }
  });
  return {
    item: { itemIndex: 0, text, x: 0, y: 100, width: glyphs.at(-1)!.x1, fontSize: 12, angle: 0, fontKey: 'F1', blank: false, endsLine: true },
    trace: { itemIndex: 0, firstOp: 1, lastOp: 1, invisible: false, characters },
  };
};

test('a page item read through a damaged map gets its real text, and keeps the damaged one for the save', () => {
  const face = prepareRecoveryFace(fontkit.create(mukta))!;
  const font: RecoveryFont = { faces: [{ face, font: { baseFont: 'F', bytes: mukta, cidToGid: null, widths: new Map(), defaultWidth: 1000 } }] };
  // Word's map gives each glyph of "जि" the other's letter: the first glyph (the i-matra) reads
  // "व", so "जिल्हा परिषद" comes back as something else; every glyph still names one letter.
  const glyphs = page(face.font, ['जिल्हा', 'परिषद'], (id, index) => (index === 0 ? 'व' : String.fromCodePoint(0x0915 + (id % 30))));
  const said = glyphs.map((glyph) => (glyph.space ? ' ' : glyph.unicode)).join('');
  const { item, trace } = itemOf(said, glyphs);
  const result = recoverDrawnItems([item], new Map([[0, trace]]), glyphs, () => font);
  assert.equal(result.items[0].text, 'जिल्हा परिषद');
  assert.equal(result.items[0].sourceText, said);
  assert.equal(result.items[0].devanagariGlyphs, 'recovered');
  assert.deepEqual([...result.wrongMaps], ['F1']);
});

test('a word that does not prove stays as it was and marks its item unproven', () => {
  const face = prepareRecoveryFace(fontkit.create(mukta))!;
  const font: RecoveryFont = { faces: [{ face, font: { baseFont: 'F', bytes: mukta, cidToGid: null, widths: new Map(), defaultWidth: 1000 } }] };
  const glyphs = page(face.font, ['निर्णय', 'क्रमांक'], (id) => String.fromCodePoint(0x0915 + (id % 30)));
  // The second word ends in an i-matra glyph: no text shapes to that, since a shaper always draws
  // the i-matra before its consonant.
  const matra = face.font.glyphForCodePoint(0x093f).id;
  const last = glyphs[glyphs.length - 1];
  const mixed = [...glyphs, { ...last, code: matra, unicode: 'ि', x0: last.x1, x1: last.x1 + 6 }];
  const said = mixed.map((glyph) => (glyph.space ? ' ' : glyph.unicode)).join('');
  const { item, trace } = itemOf(said, mixed);
  const result = recoverDrawnItems([item], new Map([[0, trace]]), mixed, () => font);
  assert.equal(result.items[0].devanagariGlyphs, 'unproven');
  assert.ok(result.items[0].text.startsWith('निर्णय '));
  assert.equal(result.items[0].text.slice('निर्णय '.length), said.slice(said.indexOf(' ') + 1));
  // A word that reverses into another valid word is not an error: "क्रमांक" drawn backwards is
  // "कांमक्र", which shapes to exactly those glyphs. Only the glyphs say what is typed.
});

test('a word drawn across two items on one line becomes one item', () => {
  const face = prepareRecoveryFace(fontkit.create(mukta))!;
  const font: RecoveryFont = { faces: [{ face, font: { baseFont: 'F', bytes: mukta, cidToGid: null, widths: new Map(), defaultWidth: 1000 } }] };
  const glyphs = page(face.font, ['विद्यार्थी'], (id) => String.fromCodePoint(0x0915 + (id % 30)));
  const half = Math.ceil(glyphs.length / 2);
  const parts = [glyphs.slice(0, half), glyphs.slice(half)];
  const items: PositionedTextSource[] = [];
  const traces = new Map<number, TextItemTrace>();
  parts.forEach((part, itemIndex) => {
    const offset = itemIndex === 0 ? 0 : half;
    const text = part.map((glyph) => glyph.unicode).join('');
    items.push({ itemIndex, text, x: part[0].x0, y: 100, width: part.at(-1)!.x1 - part[0].x0, fontSize: 12, angle: 0, fontKey: 'F1', blank: false, endsLine: itemIndex === 1 });
    traces.set(itemIndex, { itemIndex, firstOp: 1, lastOp: 1, invisible: false, characters: part.map((_, index) => ({ start: index, end: index + 1, first: offset + index, last: offset + index })) });
  });
  const result = recoverDrawnItems(items, traces, glyphs, () => font);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].text, 'विद्यार्थी');
  assert.equal(result.items[0].width, glyphs.at(-1)!.x1 - glyphs[0].x0);
});

test('words split at space glyphs and at gaps no word has', () => {
  const glyph = (x0: number, x1: number, space = false): DrawnGlyph => ({ unicode: space ? ' ' : 'क', space, op: 1, x0, y0: 0, x1, y1: 0, em: 10, dx: 1, dy: 0, invisible: false, font: 'F1' });
  assert.deepEqual(drawnWords([glyph(0, 5), glyph(5, 10), glyph(10, 13, true), glyph(13, 18), glyph(30, 35)]), [
    { first: 0, last: 1 }, { first: 3, last: 3 }, { first: 4, last: 4 },
  ]);
});

test('a glyph the map leaves without a character makes the whole font untrusted', () => {
  const face = prepareRecoveryFace(fontkit.create(mukta))!;
  const font: RecoveryFont = { faces: [{ face, font: { baseFont: 'F', bytes: mukta, cidToGid: null, widths: new Map(), defaultWidth: 1000 } }] };
  // Chrome leaves the i-matra variant unnamed; the word also fails (a stray i-matra at its end),
  // so its text would read without the letter, which no spelling rule notices.
  const glyphs = page(face.font, ['हिन्दी'], (id) => (id === drawn(face.font, 'हि')[0] ? '' : String.fromCodePoint(0x0915 + (id % 30))));
  const last = glyphs[glyphs.length - 1];
  const failing = [...glyphs, { ...last, code: face.font.glyphForCodePoint(0x093f).id, unicode: '', x0: last.x1, x1: last.x1 + 6 }];
  const said = failing.filter((glyph) => glyph.unicode).map((glyph) => glyph.unicode).join('');
  const { item, trace } = itemOf(said, failing.filter((glyph) => glyph.unicode));
  // Glyph indexes in the trace must point into the full list.
  const indexes = failing.flatMap((glyph, index) => (glyph.unicode ? [index] : []));
  trace.characters.forEach((character, index) => { character.first = indexes[index]; character.last = indexes[index]; });
  const result = recoverDrawnItems([item], new Map([[0, trace]]), failing, () => font);
  assert.equal(result.items[0].devanagariGlyphs, 'unproven');
  assert.deepEqual([...result.wrongMaps], ['F1']);
});

test('a proven word split across PDF.js lines carries its original removal codes to the correct line', () => {
  const face = prepareRecoveryFace(fontkit.create(mukta))!;
  const font: RecoveryFont = { faces: [{ face, font: { baseFont: 'F', bytes: mukta, cidToGid: null, widths: new Map(), defaultWidth: 1000 } }] };
  const first = page(face.font, ['आज'], () => 'क');
  const second = page(face.font, ['विद्यार्थी'], () => 'ज').map(g => ({ ...g, y0: 680, y1: 680 }));
  const a = itemOf('क'.repeat(first.length) + 'ज', [...first, second[0]]);
  const b = itemOf('ज'.repeat(second.length - 1), second.slice(1));
  b.item.itemIndex = b.trace.itemIndex = 1;
  b.item.y = 120;
  b.trace.characters.forEach(c => { c.first += first.length + 1; c.last += first.length + 1; });
  const result = recoverDrawnItems([a.item, b.item], new Map([[0, a.trace], [1, b.trace]]), [...first, ...second], () => font);
  assert.deepEqual(result.items.map(i => i.text), ['आज', 'विद्यार्थी']);
  assert.deepEqual(result.items.map(i => i.sourceText), ['क'.repeat(first.length), 'ज'.repeat(second.length)]);
});
