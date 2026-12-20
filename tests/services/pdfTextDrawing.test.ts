import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

import {
  applyPageDrawing,
  buildTextBlocks,
  positionTextItems,
  readPageDrawing,
  traceTextItems,
  type PositionedTextSource,
} from '../../services/pdfTextBlocks.ts';

import { drawnGlyphColors } from '../../services/pdfGlyphInks.ts';

const OPS = pdfjs.OPS as unknown as Record<string, number>;

/** A tiny operator list builder, shaped like PDF.js's own. */
const list = () => {
  const fnArray: number[] = [];
  const argsArray: unknown[] = [];
  const api = {
    op(name: string, args: unknown = null) {
      fnArray.push(OPS[name]);
      argsArray.push(args);
      return api;
    },
    /** A text object at (x, y) in `size` pt, with letters and TJ numbers as PDF.js reports them. */
    text(x: number, y: number, size: number, glyphs: Array<string | number>, state: { tc?: number; mode?: number } = {}) {
      api.op('beginText').op('setFont', ['F1', size]);
      if (state.tc !== undefined) api.op('setCharSpacing', [state.tc]);
      if (state.mode !== undefined) api.op('setTextRenderingMode', [state.mode]);
      api.op('setTextMatrix', [[1, 0, 0, 1, x, y]]);
      api.op('showText', [glyphs.map((glyph) => typeof glyph === 'number'
        ? glyph
        : { unicode: glyph, isSpace: glyph === ' ', width: glyph === ' ' ? 250 : 600 })]);
      return api.op('endText');
    },
    image(rect: [number, number, number, number], { masked = false } = {}) {
      api.op('save').op('transform', [rect[2] - rect[0], 0, 0, rect[3] - rect[1], rect[0], rect[1]]);
      if (masked) api.op('save').op('setGState', [[['SMask', false]]]);
      api.op('paintImageXObject', ['img', 10, 10]);
      if (masked) api.op('restore');
      return api.op('restore');
    },
    done: () => ({ fnArray, argsArray }),
  };
  return api;
};

/** A text item as positionTextItems makes it, in a page whose user space is its viewport. */
const item = (itemIndex: number, text: string, x: number, y: number, width: number, size = 10): PositionedTextSource => ({
  itemIndex, text, x, y, width, fontSize: size, angle: 0, fontKey: 'F1', blank: text.trim() === '', endsLine: false,
  sourcePdfRect: [x, y, x + width, y + size],
});

/** Every letter of `word` advanced 0.6 em plus `tracking`, as the glyph list draws it. */
const tracked = (text: string, tracking: number) => [...text].flatMap((character, index) => (
  index === 0 ? [character] : [-tracking * 1000, character]
));

const analyse = (items: PositionedTextSource[], operators: ReturnType<ReturnType<typeof list>['done']>) => {
  const drawing = readPageDrawing(operators, OPS);
  return applyPageDrawing(items, traceTextItems(items, drawing), drawing);
};

test('letter spacing that PDF.js read as a space after every letter is rebuilt with the real word gap', () => {
  // "BLISTERED TOMATO" at +0.12 em, its word gap a real space glyph, as the Getty menu sets it.
  const glyphs = [...tracked('BLISTERED', 0.12), -120, ' ', -120, ...tracked('TOMATO', 0.12)];
  const operators = list().text(100, 500, 10, glyphs).done();
  const spaced = 'B L I S T E R E D T O M A T O';
  const [result] = analyse([item(0, spaced, 100, 500, 113)], operators);

  assert.equal(result.text, 'BLISTERED TOMATO');
  assert.ok(Math.abs(result.tracking! - 0.12) < 0.001, `tracking ${result.tracking}`);
  assert.equal(result.width, 113, 'the item keeps its measured width');

  const [block] = buildTextBlocks([result], 0);
  const [run] = block.lines[0].runs;
  assert.equal(block.text, 'BLISTERED TOMATO');
  assert.equal(run.sourceText, 'BLISTERED TOMATO', 'matches what PDFium reads from the text object');
  assert.deepEqual([run.charStart, run.charEnd, run.u0, run.u1], [0, 16, 100, 213]);
  assert.equal(run.tracking, result.tracking);
});

test('a word gap made only by positioning survives, and the spacing is read across separate text objects', () => {
  // Character spacing (Tc) instead of TJ numbers, the word gap a jump of the text position, and
  // the second word drawn by a text object of its own.
  const operators = list()
    .text(100, 500, 10, [...'SIDE'], { tc: 1.5 })
    .text(100 + 4 * 6 + 3 * 1.5 + 6, 500, 10, [...'DISHES'], { tc: 1.5 })
    .done();
  const [result] = analyse([item(0, 'S I D E D I S H E S', 100, 500, 73)], operators);
  assert.equal(result.text, 'SIDE DISHES');
  assert.ok(Math.abs(result.tracking! - 0.15) < 0.001, `tracking ${result.tracking}`);
});

test('a letter-spaced heading is its own paragraph, apart from the text under it', () => {
  const glyphs = [...tracked('BLISTERED', 0.12), -120, ' ', -120, ...tracked('TOMATO', 0.12)];
  const operators = list()
    .text(100, 500, 10, glyphs)
    .text(100, 512, 10, [...'heirloom tomato', ' ', ...'burrata'])
    .done();
  const items = analyse([
    item(0, 'B L I S T E R E D T O M A T O', 100, 500, 113),
    item(1, 'heirloom tomato burrata', 100, 512, 140),
  ], operators);
  assert.deepEqual(buildTextBlocks(items, 0).map((block) => block.text), ['BLISTERED TOMATO', 'heirloom tomato burrata']);

  // Without the drawing evidence the same two lines are one paragraph, as before.
  const plain = [item(0, 'BLISTERED TOMATO', 100, 500, 113), item(1, 'heirloom tomato burrata', 100, 512, 140)];
  assert.equal(buildTextBlocks(plain, 0).length, 1);
});

test('real spaces are never taken out', () => {
  // TeX sets words apart by positioning alone, about a third of an em.
  const wordGaps = list().text(100, 500, 10, ['A', -330, 'B', -330, 'C', -330, 'D']).done();
  assert.equal(analyse([item(0, 'A B C D', 100, 500, 34)], wordGaps)[0].text, 'A B C D');

  // Dot leaders are spaced characters, not letters.
  const leaders = list().text(100, 500, 10, ['.', -150, '.', -150, '.', -150, '.']).done();
  assert.equal(analyse([item(0, '. . . .', 100, 500, 28)], leaders)[0].text, '. . . .');

  // Ordinary text, a real space between words and the letters set tight.
  const prose = list().text(100, 500, 10, [...'Fresh', ' ', ...'bread']).done();
  const [plain] = analyse([item(0, 'Fresh bread', 100, 500, 62.5)], prose);
  assert.equal(plain.text, 'Fresh bread');
  assert.equal(plain.tracking, undefined);
});

test('text that cannot be matched to its glyphs is left as PDF.js reported it', () => {
  const operators = list().text(100, 500, 10, tracked('ABC', 0.2)).done();
  const [result] = analyse([item(0, 'X Y Z', 100, 500, 22)], operators);
  assert.equal(result.text, 'X Y Z');
  assert.equal(result.hidden, undefined);
});

test('invisible text and text under an opaque picture are marked hidden, and so is their paragraph', () => {
  // An OCR scan: the page picture, then invisible text over it.
  const invisible = list().image([0, 0, 600, 800]).text(100, 500, 10, [...'Scanned words'], { mode: 3 }).done();
  const [ocr] = analyse([item(0, 'Scanned words', 100, 500, 70)], invisible);
  assert.equal(ocr.hidden, 'invisible');
  assert.equal(buildTextBlocks([ocr], 0)[0].hiddenText, 'invisible');

  // Invisible text with no picture is the searchable copy of words drawn another way (this app's
  // shaped Devanagari writes one), and stays editable.
  const logical = list().text(100, 500, 10, [...'Shaped words'], { mode: 3 }).done();
  const [copy] = analyse([item(0, 'Shaped words', 100, 500, 70)], logical);
  assert.equal(copy.hidden, undefined);

  // An ABBYY-style page: the text layer first, the scanned page drawn over all of it.
  const covered = list().text(100, 500, 10, [...'Scanned words']).image([0, 0, 600, 800]).done();
  const [under] = analyse([item(0, 'Scanned words', 100, 500, 70)], covered);
  assert.equal(under.hidden, 'covered');
  assert.equal(buildTextBlocks([under], 0)[0].hiddenText, 'covered');
});

test('pictures that do not hide text leave it editable', () => {
  const words = () => [item(0, 'Visible words', 100, 500, 70)];
  const cases: Array<[string, ReturnType<ReturnType<typeof list>['done']>]> = [
    ['drawn before the text', list().image([0, 0, 600, 800]).text(100, 500, 10, [...'Visible words']).done()],
    ['with a mask of its own', list().text(100, 500, 10, [...'Visible words']).image([0, 0, 600, 800], { masked: true }).done()],
    ['beside the text', list().text(100, 500, 10, [...'Visible words']).image([300, 0, 600, 800]).done()],
    ['half transparent', list().text(100, 500, 10, [...'Visible words'])
      .op('save').op('setGState', [[['ca', 0.5]]]).image([0, 0, 600, 800]).op('restore').done()],
    ['multiplied over it', list().text(100, 500, 10, [...'Visible words'])
      .op('save').op('setGState', [[['BM', 'multiply']]]).image([0, 0, 600, 800]).op('restore').done()],
  ];
  cases.forEach(([name, operators]) => {
    const [result] = analyse(words(), operators);
    assert.equal(result.hidden, undefined, name);
    assert.equal(buildTextBlocks([result], 0)[0].hiddenText, undefined, name);
  });
});

test('a paragraph is marked hidden only when most of it is', () => {
  const operators = list()
    .image([0, 0, 600, 800])
    .text(100, 500, 10, [...'Hidden'], { mode: 3 })
    .text(140, 500, 10, [...'and plainly visible words'], { mode: 0 })
    .done();
  const items = analyse([item(0, 'Hidden', 100, 500, 36), item(1, 'and plainly visible words', 140, 500, 140)], operators);
  assert.equal(items[0].hidden, 'invisible');
  assert.equal(items[1].hidden, undefined);
  assert.equal(buildTextBlocks(items, 0)[0].hiddenText, undefined);
});

/** The real documents the fixes were made for, when this checkout has the corpus. */
const corpus = 'output/web/edit-fonts-2026-12-18-more/corpus';
const pageItems = async (file: string) => {
  const document = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(`${corpus}/${file}`)), verbosity: 0 }).promise;
  const page = await document.getPage(1);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const items = positionTextItems(content.items, viewport.transform, pdfjs.Util.transform, viewport.scale,
    (transform, width, height) => [transform[4], transform[5], transform[4] + width, transform[5] + Math.max(1, height)]);
  const drawing = readPageDrawing(await page.getOperatorList(), OPS);
  return applyPageDrawing(items, traceTextItems(items, drawing), drawing);
};

test('corpus: the Getty menu headings and the BDL scan', { skip: !existsSync(`${corpus}/menu-getty.pdf`) && 'corpus not in this checkout' }, async () => {
  const getty = await pageItems('menu-getty.pdf');
  const texts = getty.map((entry) => entry.text);
  assert.ok(texts.includes('BLISTERED TOMATO'));
  assert.ok(texts.includes('SOUP OF THE SEASON (V)'));
  assert.ok(texts.includes('heirloom tomato, burrata, pesto, aged balsamic'));
  assert.equal(getty.filter((entry) => entry.hidden).length, 0);

  const bdl = await pageItems('in-bdl-annual.pdf');
  const visible = bdl.filter((entry) => !entry.blank);
  assert.ok(visible.length > 0 && visible.every((entry) => entry.hidden === 'covered'));
});

test('one merged PDF.js item keeps grey words and the opacity in a saved graphics state', () => {
  const operators = list()
    .text(50, 200, 10, [...'AB'])
    .op('save').op('setFillRGBColor', ['#777777']).text(62, 200, 10, [...'CD'])
    .op('restore').op('save').op('setGState', [[['ca', 0.6]]]).text(74, 200, 10, [...'EF'])
    .op('restore').text(86, 200, 10, [...'GH']).done();
  const [block] = buildTextBlocks(analyse([item(0, 'ABCDEFGH', 50, 200, 48)], operators), 0);
  assert.deepEqual(drawnGlyphColors(block), {
    dominant: '#000000',
    lines: [['#000000', '#000000', '#777777', '#777777', '#666666', '#666666', '#000000', '#000000']],
  });
  // One missing letter may use pixels without discarding its neighbours.
  block.lines[0].runs[0].sourceInks![0] = '';
  const partial = drawnGlyphColors(block, () => ({ dominant: '#cc0000', lines: null }));
  assert.deepEqual(partial?.lines?.[0].slice(0, 4), ['#cc0000', '#000000', '#777777', '#777777']);
  delete block.lines[0].runs[0].sourceInks;
  assert.equal(drawnGlyphColors(block), null);
});

test('a repeated print pass is one visible phrase and cannot be rewritten as a single text object', () => {
  const copies = [item(0, 'Total amount due', 50, 100, 90), item(1, 'Total amount due', 50.3, 100, 90),
    item(2, 'Total amount due', 49, 101, 90)];
  const [block] = buildTextBlocks(copies, 0);
  assert.equal(block.text, 'Total amount due');
  assert.equal(block.lines[0].runs[0].overprinted, true);
  const separate = buildTextBlocks([copies[0], item(3, 'Total amount due', 150, 100, 90)], 0);
  assert.equal(separate.flatMap(b => b.lines.flatMap(l => l.runs)).filter(r => r.text.trim()).length, 2);
  assert.equal(separate.some(b => b.lines.some(l => l.runs.some(r => r.overprinted))), false);
});

test('a solid run keeps its exact ink without reading its edge pixels', () => {
  const draw = list().op('setFillRGBColor', ['#717171']).text(50, 200, 10, [...'AB'], { mode: 2 }).done();
  const [block] = buildTextBlocks(analyse([item(0, 'AB', 50, 200, 12)], draw), 0);
  assert.deepEqual(drawnGlyphColors(block, () => assert.fail('unexpected fallback')), { dominant: '#717171', lines: null });
});

test('Type 3 glyphs inherit fill only when their program declares it', () => {
  const ops = list().op('setFillRGBColor', ['#408080']).op('setFont', ['F1', 10])
    .op('showText', [[{ unicode: 'H', operatorListId: 'self' }, { unicode: 'I', operatorListId: 'inherited' }]]).done();
  const result = readPageDrawing(ops, OPS, undefined, false, (_, id) => id === 'inherited');
  assert.deepEqual(result.glyphs.map(g => g.ink), [undefined, '#408080']);
});

test('an overprinted prefix is still a duplicate when the fill continues past the stroke', () => {
  const prefix = item(0, 'Rosso, Bianco', 70, 100, 52);
  const whole = item(1, 'Rosso, Bianco 6', 70, 100, 61);
  for (const pair of [[prefix, whole], [whole, prefix]]) {
    const [block] = buildTextBlocks(pair, 0);
    assert.equal(block.text, 'Rosso, Bianco 6');
    assert.equal(block.lines[0].runs[0].overprinted, true);
  }
});

test('clip intersections and transformed form bounds hide only the text outside them', () => {
  const rect = [0, 0, 0, 1, 30, 0, 1, 30, 30, 1, 0, 30, 4];
  const clip = [OPS.endPath, [rect], [0, 0, 30, 30]];
  const ops = list().op('save').op('clip').op('constructPath', clip)
    .text(1, 10, 10, [...'ONE'])
    .op('save').op('transform', [1, 0, 0, 1, 40, 0]).op('eoClip').op('constructPath', clip)
    .text(1, 10, 10, [...'TWO']).op('restore')
    .op('paintFormXObjectBegin', [[1, 0, 0, 1, 5, 0], [0, 0, 10, 30]])
    .text(12, 10, 10, [...'BAD']).op('paintFormXObjectEnd').op('restore')
    .text(41, 10, 10, [...'END']).done();
  const items = ['ONE', 'TWO', 'BAD', 'END'].map((word, n) => item(n, word, [1, 41, 17, 41][n], 10, 18));
  assert.deepEqual(analyse(items, ops).map(i => i.text), ['ONE', 'END']);
  assert.equal(readPageDrawing(ops, OPS, undefined, true).glyphs.length, 12);
});

test('a non-rectangular clip protects its edge but accepts a fully contained line', () => {
  const path = [0, 0, 0, 1, 34, 0, 1, 30, 100, 1, 0, 100, 4];
  const ops = list().op('save').op('clip').op('constructPath', [OPS.endPath, [path], [0, 0, 100, 100]])
    .text(5, 24, 10, [...'FIRST']).op('restore').text(5, 12, 10, [...'NEXT']).done();
  const items = analyse([item(0, 'FIRST', 5, 24, 30), item(1, 'NEXT', 5, 12, 24)], ops);
  assert.deepEqual(items.map(i => !!i.overprinted), [true, false]);
  assert.equal(buildTextBlocks(items, 0).length, 2);
  const inside = list().op('clip').op('constructPath', [OPS.endPath, [path], [0, 0, 34, 100]])
    .text(5, 24, 10, [...'ONE']).done();
  assert.equal(analyse([item(0, 'ONE', 5, 24, 18)], inside)[0].overprinted, undefined);
});

test('a matching stroke and fill form one editable item with both passes retained for removal', () => {
  const ops = list().op('setLineWidth', [0.3]).text(50, 20, 10, [...'OLD'], { mode: 1 })
    .text(50, 20, 10, [...'OLD'], { mode: 0 }).done();
  const items = analyse([item(0, 'OLD', 50, 20, 18), item(1, 'OLD', 50, 20, 18)], ops);
  assert.equal(items.length, 1);
  assert.equal(items[0].verifiedRedraw, true);
  assert.equal(items[0].overprinted, undefined);
  const { glyphs } = readPageDrawing(ops, OPS, undefined, true);
  assert.deepEqual(glyphs.map(g => g.partner), [3, 4, 5, 0, 1, 2]);
  assert.ok(glyphs.slice(3).every(g => g.boldStroke === 0.3));
});

test('overlapping missing character codes do not prove two visible letters are the same', () => {
  const ops = list().text(5, 24, 10, ['\0']).text(5.1, 24, 10, ['\0']).done();
  assert.ok(readPageDrawing(ops, OPS).glyphs.every(g => !g.pass));
});

test('only a fully opaque sheet hides the version painted beneath it', () => {
  const rect = [0, 0, 0, 1, 400, 0, 1, 400, 400, 1, 0, 400, 4];
  for (const alpha of [1, 0.8]) {
    const ops = list().text(50, 50, 12, [...'OLD']).op('save').op('setFillRGBColor', ['#ffffff'])
      .op('setGState', [[['ca', alpha]]]).op('constructPath', [OPS.eoFill, [rect], [0, 0, 400, 400]])
      .op('restore').text(50, 50, 12, [...'NEW']).done();
    const { glyphs } = readPageDrawing(ops, OPS);
    assert.ok(glyphs.slice(0, 3).every(g => !!g.clipped === (alpha === 1)));
    assert.ok(glyphs.slice(3).every(g => !g.clipped));
  }
});

test('printer marks outside the page do not force an unrelated paragraph through stream removal', () => {
  const rect = [0, 0, 0, 1, 100, 0, 1, 100, 100, 1, 0, 100, 4];
  for (const x of [50, 400]) {
    const ops = list().op('save').op('clip').op('constructPath', [OPS.endPath, [rect], [0, 0, 100, 100]])
      .text(x, 120, 10, [...'OLD']).op('restore').text(50, 120, 10, [...'PAY']).done();
    const [row] = analyse([item(0, 'OLD', x, 120, 18), item(1, 'PAY', 50, 120, 18)], ops);
    assert.equal(row.text, 'PAY');
    assert.equal(!!row.verifiedRedraw, x === 50);
  }
});

test('a cut cell can split before the next show, but a text mask protects the whole item', () => {
  const operators = list().text(10, 50, 10, ['A']).text(16, 50, 10, ['B']).done();
  const items = [item(0, 'AB', 10, 50, 12)];
  const drawing = readPageDrawing(operators, OPS);
  const traces = traceTextItems(items, drawing);
  for (const clipping of ['edge', 'mask', 'masked'] as const) {
    Object.assign(drawing.glyphs[0], { singleLineClip: 'tight', clipping });
    const parts = applyPageDrawing(items, traces, drawing);
    assert.deepEqual(parts.map(p => [p.text, !!p.overprinted]),
      clipping === 'edge' ? [['A', true], ['B', false]] : [['AB', true]]);
  }
});
