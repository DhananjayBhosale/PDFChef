import assert from 'node:assert/strict';
import test from 'node:test';
import { damagedDevanagariFonts, devanagariSpellingErrors, hasUnshapedIndicScript } from '../../services/pdfDevanagari.ts';
import { paragraphClearances, planNativePdfTextEdits, type PdfTextObjectSnapshot } from '../../services/pdfNativeTextPlanning.ts';

// Text as Edit PDF read it from a Maharashtra government resolution exported by Word with Sakal
// Marathi (the printed words are "जि.रायगड ... जलदगतीने निराकरण ... निवारण कक्ष स्थापन").
const DAMAGED_HEADING = 'वि.रायगड यांच्या परीक्षा ि विकालविषयक तक्रारींचे\nिलदगतीिे विराकरण करण्यासाठी " विभागीय\nविद्यार्थी तक्रार वििारण कक्ष" स्र्थापि करण्याबाबत.';
// The same document's next line reads as valid spelling, though its letters are just as wrong
// ("कलसवचि" for "कुलसचिव"): only the font's record on the page gives it away.
const PLAUSIBLE_BUT_WRONG = '1) कलसवचि, डॉ. बाबासाहेब आंबेडकर तंत्रशास्त्र विद्यापीठ\nवद.05.11.2026';
const CORRECT = 'महाराष्ट्र शासन उच्च व तंत्रशिक्षण विभाग। डॉ. बाबासाहेब आंबेडकर तंत्रशास्त्र विद्यापीठ, लोणेरे, जि. रायगड यांच्या परीक्षा व निकालविषयक तक्रारींचे जलदगतीने निराकरण करण्यासाठी "विभागीय विद्यार्थी तक्रार निवारण कक्ष" स्थापन करण्याबाबत. कुलसचिव, ॐ, सोऽहम्, क़िला, हिंदी, प्रातः, ऑफिस, पॉलिसी, अँड, धर्म, कार्य।';

test('correct Hindi and Marathi spelling has no errors', () => {
  assert.equal(devanagariSpellingErrors(CORRECT), 0);
  assert.equal(devanagariSpellingErrors('Latin only, 2026'), 0);
});

test('text read through a damaged glyph map shows spelling errors', () => {
  // "ि" alone and at the start of words, "िि" and "ीि" pairs.
  assert.ok(devanagariSpellingErrors(DAMAGED_HEADING) >= 4);
  assert.equal(devanagariSpellingErrors(PLAUSIBLE_BUT_WRONG), 0);
  // Glyphs with no character and orphaned signs.
  assert.ok(devanagariSpellingErrors('\u0000क \u0000ी प') >= 2);
  assert.ok(devanagariSpellingErrors('स्थ ा न') >= 1);
});

test('a font is judged by all its text on the page, not one paragraph', () => {
  // The plausible line is in the same font as the damaged heading, so it is caught too.
  assert.deepEqual([...damagedDevanagariFonts([
    { text: DAMAGED_HEADING, fontKey: 'f1' },
    { text: PLAUSIBLE_BUT_WRONG, fontKey: 'f1' },
    { text: `${CORRECT} ${CORRECT} ${CORRECT} ${CORRECT}`, fontKey: 'f2' },
    { text: 'Latin heading', fontKey: 'f3' },
  ])], ['f1']);
  // One stray error in a long, otherwise correct page is a split word, not a damaged map.
  assert.equal(damagedDevanagariFonts([{ text: `${CORRECT} ${CORRECT} ${CORRECT} ि`, fontKey: 'f2' }]).size, 0);
});

test('a page whose Devanagari is mostly damaged distrusts every Devanagari font on it', () => {
  // The heading font has one short line that breaks no rule ("सहभामिता" for "सहभागिता").
  const damaged = damagedDevanagariFonts([
    { text: DAMAGED_HEADING, fontKey: 'body' },
    { text: 'AI 101) में सहभामिता के संबंध में।', fontKey: 'heading' },
    { text: 'Ministry of Education', fontKey: 'latin' },
  ]);
  assert.deepEqual([...damaged].sort(), ['body', 'heading']);
});

test('a redrawn paragraph is cleared line by line, not by its whole box', () => {
  // A right-aligned heading: its first line is short, and the rest of that row belongs to another
  // paragraph (", लोणेरे," at x 520-548) that must stay in the file.
  const clearances = paragraphClearances({
    pageIndex: 0,
    script: 'devanagari',
    runDeletions: [
      { sourceText: 'डॉ. बाबासाहेब आंबेडकर तंत्रशास्त्र विद्यापीठ', sourcePdfRect: [345, 800, 519, 812] },
      { sourceText: 'वि.रायगड यांच्या परीक्षा ि विकालविषयक तक्रारींचे', sourcePdfRect: [345, 782, 548, 794] },
      { sourceText: 'िलदगतीिे विराकरण करण्यासाठी " विभागीय', sourcePdfRect: [345, 764, 548, 776] },
    ],
  });
  assert.equal(clearances.length, 3);
  const [first, second] = clearances;
  assert.ok(first.pdfRect[2] <= 520.5, `first line's area reaches ${first.pdfRect[2]}, into the next paragraph`);
  assert.ok(second.pdfRect[2] >= 548, 'a full line keeps its whole width');
  assert.deepEqual(first.sourceTexts, ['डॉ. बाबासाहेब आंबेडकर तंत्रशास्त्र विद्यापीठ']);
  // Lines still overlap vertically, so a tall glyph on one line is inside some area.
  assert.ok(first.pdfRect[1] < second.pdfRect[3]);
});

test('runs on one line share an area and never reach past the paragraph', () => {
  const clearances = paragraphClearances({
    pageIndex: 2,
    runDeletions: [
      { sourceText: 'Bold lead-in', sourcePdfRect: [72, 700, 140, 711] },
      { sourceText: 'and the rest of the line', sourcePdfRect: [140, 700, 300, 711] },
      { sourceText: 'second line', sourcePdfRect: [72, 686, 150, 697] },
    ],
  });
  assert.equal(clearances.length, 2);
  assert.equal(clearances[0].pdfRect[0], 72);
  assert.equal(clearances[0].pdfRect[2], 300);
  assert.ok(clearances[1].pdfRect[2] > 150 && clearances[1].pdfRect[2] < 152);
  assert.equal(clearances[0].sourceTexts, undefined);
});

test('Indic scripts other than Devanagari are recognised as unshaped here', () => {
  for (const text of ['পশ্চিমবঙ্গ', 'ગુજરાત', 'தமிழ்நாடு', 'తెలంగాణ', 'ਪੰਜਾਬ', 'ಕನ್ನಡ', 'മലയാളം', 'ଓଡ଼ିଆ']) {
    assert.equal(hasUnshapedIndicScript(text), true, text);
  }
  for (const text of ['महाराष्ट्र शासन', 'Latin 2026', 'Ünïcödé — “quotes”']) assert.equal(hasUnshapedIndicScript(text), false, text);
});

test('a line is split around another paragraph\'s text between its runs', () => {
  // "to 23" [rd] "January, 2026" — the superscript belongs to another paragraph and must stay.
  const [area, ...rest] = paragraphClearances({
    pageIndex: 0,
    runDeletions: [
      { sourceText: 'to 23', sourcePdfRect: [300, 561, 323.5, 573] },
      { sourceText: 'January, 2026', sourcePdfRect: [333, 561, 420, 573] },
      { sourceText: 'Bose Jayanti', sourcePdfRect: [72, 547, 150, 559] },
    ],
    keepOut: [
      [323.7, 565, 332.8, 572], // "rd", raised
      [152, 547, 300, 559], // " as Parakram Diwas)" after the short last line
      [72, 575, 560, 587], // the line above, which is not on any of these rows
    ],
  });
  assert.equal(rest.length, 2);
  assert.ok(area.pdfRect[2] <= 323.7, `first stretch ends at ${area.pdfRect[2]}`);
  assert.ok(rest[0].pdfRect[0] >= 332.8, `second stretch starts at ${rest[0].pdfRect[0]}`);
  assert.ok(rest[1].pdfRect[2] <= 152, 'the short last line stops before the text beside it');
});

/**
 * "DEVICE PAD" stored as two text objects, the way Word writes kerned words, on a landscape page
 * kept as /Rotate 90: the text runs up the page (quarter turn 1), so x and y swap roles.
 */
const turnedRun = (turn: 0 | 1) => {
  type Rect = [number, number, number, number];
  // Upright (x, y) to the page's own coordinates for this turn: up the page from x = 600.
  const place = ([x0, y0, x1, y1]: Rect): Rect => (turn === 0 ? [x0, y0, x1, y1] : [600 - y1, x0, 600 - y0, x1]);
  const point = ([x, y]: [number, number]): [number, number] => (turn === 0 ? [x, y] : [600 - y, x]);
  let left = 72;
  const objects: PdfTextObjectSnapshot[] = ['DEVICE ', 'PAD'].map((text, objectIndex) => {
    const characters = [...text].map((character, index) => {
      const box: Rect = [left + index * 10, 690, left + index * 10 + 10, 708];
      return { pageCharacterIndex: objectIndex * 10 + index, text: character, start: index, end: index + 1, generated: false, bounds: place(box) };
    });
    const object = { objectIndex, text, bounds: place([left, 690, left + text.length * 10, 708]), characters, fontId: 1, baseline: point([left, 690]), turn };
    left += text.length * 10;
    return object;
  });
  const rect = place([72, 690, left, 710]);
  return { objects, edit: { sourceText: 'DEVICE PAD', pdfRect: rect, sourceRun: { text: 'DEVICE PAD', start: 0, end: 10, pdfRect: rect }, replacementText: 'DEVICE PAP' } };
};

test('a word split across text objects is rewritten in place on a page turned a quarter', () => {
  for (const turn of [0, 1] as const) {
    const { objects, edit } = turnedRun(turn);
    const result = planNativePdfTextEdits(objects, [edit]);
    assert.equal(result.supported, true, `turn ${turn}: ${'reason' in result ? result.reason : ''}`);
    if (result.supported) assert.deepEqual(result.changes, [{ objectIndex: 1, originalText: 'PAD', replacementText: 'PAP' }]);
  }
  // Objects turned another way than the run are not its fragments.
  const { objects, edit } = turnedRun(1);
  assert.equal(planNativePdfTextEdits(objects.map((object) => ({ ...object, turn: 0 as const })), [edit]).supported, false);
});

test('a paragraph turned a quarter is cleared with its descenders across the writing direction', () => {
  // Upright, the area reaches below each line; running up the page (turn 1), "below" is +x.
  const upright = paragraphClearances({ pageIndex: 0, runDeletions: [{ sourceText: 'Joining fee', sourcePdfRect: [100, 500, 200, 512] }] });
  const turned = paragraphClearances({ pageIndex: 0, turn: 1, runDeletions: [{ sourceText: 'Joining fee', sourcePdfRect: [88, 100, 100, 200] }] });
  const [ux0, uy0, ux1, uy1] = upright[0].pdfRect;
  const [tx0, ty0, tx1, ty1] = turned[0].pdfRect;
  assert.ok(uy0 < 500 && uy1 === 512 && ux0 === 100 && ux1 === 200);
  assert.ok(tx1 > 100, `descenders of text running up the page hang to the right, area ends at ${tx1}`);
  assert.ok(Math.abs(tx0 - 88) < 1e-9);
  assert.ok(Math.abs(ty0 - 100) < 1e-9 && Math.abs(ty1 - 200) < 1e-9);
  assert.ok(Math.abs((tx1 - 100) - (500 - uy0)) < 1e-9, 'the same allowance in either frame');
});
