import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acceptedGlyphs, drawnPieces, drawnTextOfLetters, learnGlyphs, proveLearnedWord, readLearnedWord, standInAgreement, standInFits,
} from '../../services/pdfDevanagariGlyphLearning.ts';
import { DRAWN_PRE_BASE_I as I, DRAWN_REPH as R, reorderDrawnDevanagari } from '../../services/pdfDevanagariLegacy.ts';

test('a typed word splits into drawn pieces and joins back', () => {
  assert.deepEqual(drawnPieces('कार्यालय'), ['क', 'ा', 'य', 'ा', R, 'ल', 'य']);
  assert.deepEqual(drawnPieces('कार्यालय', true), ['क', 'ा', 'य', R, 'ा', 'ल', 'य']);
  assert.deepEqual(drawnPieces('स्थिति'), [I, 'स्', 'थ', I, 'त']);
  assert.deepEqual(drawnPieces('प्रदेश'), ['प', '्र', 'द', 'े', 'श']);
  assert.deepEqual(drawnPieces('हैं।'), ['ह', 'ै', 'ं', '।']);
  for (const word of ['कार्यालय', 'स्थिति', 'प्रदेश', 'विद्यार्थी', 'राष्ट्रीय', 'मर्त्य', 'संख्या', 'ज़िंदगी', 'वर्षों', 'उद्देश्य']) {
    assert.equal(reorderDrawnDevanagari(drawnPieces(word).join('')), word, word);
    assert.equal(reorderDrawnDevanagari(drawnPieces(word, true).join('')), word, word);
  }
});

// A toy font: one glyph per piece, except the conjuncts it draws as one glyph.
const LIGATURES = ['क्ष', 'त्र', 'द्य', 'प्र', 'स्थ', 'ीं'];
const glyphIds = new Map<string, string>();
const shape = (word: string): string[] => {
  const pieces = drawnPieces(word);
  const glyphs: string[] = [];
  for (let at = 0; at < pieces.length; at += 1) {
    let text = pieces[at];
    const joined = pieces[at] + (pieces[at + 1] ?? '');
    if (LIGATURES.includes(joined)) { text = joined; at += 1; }
    if (!glyphIds.has(text)) glyphIds.set(text, `F1:${glyphIds.size + 3}`);
    glyphs.push(glyphIds.get(text)!);
  }
  return glyphs;
};
const TEXT = `भारत सरकार के शिक्षा मंत्रालय ने आज नई दिल्ली में राष्ट्रीय शिक्षा नीति पर एक बैठक की जिसमें सभी राज्यों के शिक्षा
मंत्री और अधिकारी शामिल हुए बैठक में विद्यालय और विद्यार्थी की स्थिति पर चर्चा हुई मंत्री ने कहा कि सरकार शिक्षा के
क्षेत्र में सुधार के लिए कार्य कर रही है और प्रदेश के सभी विद्यालय में नई व्यवस्था लागू की जाएगी क्षेत्र के अधिकारी
ने बताया कि छात्र और छात्रा दोनों के लिए नई योजना है कार्यालय में सभी पत्र समय पर नहीं आते हैं यहीं पर स्थिति
खराब है प्रधान मंत्री ने प्रदेश की प्रगति पर प्रसन्नता प्रकट की विद्या का क्षेत्र बड़ा है स्थान और स्थिति के
अनुसार कार्य किया जाएगा मित्र देश के मंत्री भी आए थे पत्र में लिखा है कि कक्षा में छात्र नहीं थे रक्षा मंत्री
ने क्षेत्र का दौरा किया विद्यालय के प्रधान ने स्थानीय अधिकारी से चर्चा की सत्र के बाद पत्रकार वहीं थे`;
const words = TEXT.split(/\s+/u);

test('glyphs are learnt from OCR-aligned words, conjunct glyphs included', () => {
  const learned = learnGlyphs(words.map((text) => ({ glyphs: shape(text), text })));
  const accepted = acceptedGlyphs(learned);
  for (const ligature of ['क्ष', 'त्र', 'द्य', 'प्र', 'स्थ']) assert.equal(accepted.get(glyphIds.get(ligature)!), ligature, ligature);
  assert.equal(accepted.get(glyphIds.get('क')!), 'क');
  assert.equal(accepted.get(glyphIds.get(I)!), I);
  assert.equal(accepted.get(glyphIds.get(R)!), R);
  for (const [glyph, text] of accepted) assert.equal([...glyphIds].find(([, id]) => id === glyph)?.[0], text);
  // Words read back from glyphs alone.
  let read = 0;
  for (const text of words) {
    const result = readLearnedWord(accepted, shape(text));
    if (result !== null) { assert.equal(result, text); read += 1; }
  }
  assert.ok(read / words.length > 0.9, `${read} of ${words.length}`);
});

test('OCR slips do not teach a glyph, and a slipped word is still read from its glyphs', () => {
  const noisy = words.map((text, at) => ({ glyphs: shape(text), text: at % 9 === 4 ? text.replace(/[कमस]/u, 'व') : text }));
  const accepted = acceptedGlyphs(learnGlyphs(noisy));
  for (const [glyph, text] of accepted) assert.equal([...glyphIds].find(([, id]) => id === glyph)?.[0], text);
  const slipped = noisy.find((word, at) => word.text !== words[at] && readLearnedWord(accepted, word.glyphs) !== null)!;
  assert.deepEqual(proveLearnedWord(accepted, slipped), { text: words[noisy.indexOf(slipped)], proof: 'glyphs' });
  assert.equal(proveLearnedWord(accepted, { glyphs: shape('शिक्षा'), text: 'शिक्षा' })?.proof, 'ocr');
});

test('a glyph seen too rarely, or read two ways, is not accepted', () => {
  const learned = learnGlyphs([
    { glyphs: ['a', 'b'], text: 'कम' }, { glyphs: ['a', 'b'], text: 'कम' }, { glyphs: ['a', 'b'], text: 'कम' },
    { glyphs: ['a', 'c'], text: 'कल' }, { glyphs: ['a', 'c'], text: 'कव' }, { glyphs: ['a', 'c'], text: 'कल' },
    { glyphs: ['d'], text: 'न' },
  ]);
  const accepted = acceptedGlyphs(learned);
  assert.deepEqual([...accepted], [['a', 'क'], ['b', 'म']]);
  assert.equal(readLearnedWord(accepted, ['a', 'c']), null);
  assert.equal(readLearnedWord(accepted, ['b', 'a']), 'मक');
});

test('letters the font names are taken as given, so one word can teach a conjunct glyph', () => {
  // Without help three glyphs for four pieces has three readings; with the plain letters known there is one.
  const word = { glyphs: ['f', 'k', 'x'], text: 'कक्षा' };
  assert.equal(acceptedGlyphs(learnGlyphs([word, word, word])).size, 0);
  const known = new Map([['k', 'क'], ['f', drawnTextOfLetters('ि')]]);
  const accepted = acceptedGlyphs(learnGlyphs([{ glyphs: ['f', 'k', 'x'], text: 'किक्षा' }, { glyphs: ['k', 'x'], text: 'कक्षा' }, { glyphs: ['x', 'k'], text: 'क्षाक' }], { known }));
  assert.equal(accepted.get('x'), 'क्षा');
  assert.equal(accepted.get('f'), I);
  assert.equal(readLearnedWord(accepted, ['f', 'k', 'x']), 'किक्षा');
});

test('a reference font stands in only when the learnt glyphs agree with its glyph ids', () => {
  const accepted = acceptedGlyphs(learnGlyphs(words.map((text) => ({ glyphs: shape(text), text }))));
  const typed = (drawn: string) => drawn.split(I).join('ि').split(R).join('र्');
  const sameFont = (glyph: string) => { const entry = [...glyphIds].find(([, id]) => id === glyph); return entry && typed(entry[0]); };
  const same = standInAgreement(accepted, sameFont);
  assert.ok(same.compared >= 20);
  assert.equal(same.agreed, same.compared);
  assert.ok(standInFits(same));
  // Another version of the font, with its glyphs numbered one further on.
  const shifted = standInAgreement(accepted, (glyph) => sameFont(`F1:${Number(glyph.slice(3)) + 1}`));
  assert.equal(standInFits(shifted), false);
  assert.equal(standInFits({ compared: 5, agreed: 5 }), false);
});
