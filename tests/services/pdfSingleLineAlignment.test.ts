import assert from 'node:assert/strict';
import test from 'node:test';

import { buildTextBlocks, type PositionedTextSource } from '../../services/pdfTextBlocks.ts';
import { planBlockEdit } from '../../services/pdfBlockEditPlanning.ts';

const run = (
  itemIndex: number, text: string, x: number, y: number, width: number, fontSize = 12, fontKey = 'body',
): PositionedTextSource => ({
  itemIndex, text, x, y, width, fontSize, fontKey, angle: 0,
  blank: text.trim() === '', endsLine: false,
  sourcePdfRect: [x, 800 - y, x + width, 800 - y + fontSize],
});

/** A letter page: full-width body text between 72 and 540, and a heading set over it. */
const page = (heading: PositionedTextSource) => buildTextBlocks([
  heading,
  run(1, 'Body text runs the full measure of the page from margin to margin here.', 72, 160, 468),
  run(2, 'A second line of the same paragraph also fills the measure completely.', 72, 174, 468),
  run(3, 'The last line is short.', 72, 188, 120),
], 0);

test('a one-line heading centred over the text is centred', () => {
  const heading = page(run(0, 'Annual Report', 256, 100, 100, 20, 'head')).find((block) => block.text === 'Annual Report');
  assert.equal(heading?.align, 'center');
});

test('a one-line heading flush with the right margin is aligned right', () => {
  const date = page(run(0, '19 December 2026', 440, 100, 100)).find((block) => block.text === '19 December 2026');
  assert.equal(date?.align, 'right');
});

test('a one-line heading at the left margin stays left', () => {
  const heading = page(run(0, 'Dear reader,', 72, 100, 70)).find((block) => block.text === 'Dear reader,');
  assert.equal(heading?.align, 'left');
});

test('a short line in a centred menu is centred even with no wide text on the page', () => {
  const blocks = buildTextBlocks([
    run(0, 'Smoked mackerel', 240, 100, 90, 12, 'dish'),
    run(1, 'Served with an endive and English apple salad', 200, 114, 170, 10, 'desc'),
    run(2, 'Main Course', 250, 150, 70, 14, 'course'),
    run(3, 'Confit duck', 255, 190, 60, 12, 'dish'),
    run(4, 'With a rich lentil cassoulet, crispy kale and herb crumb', 180, 204, 210, 10, 'desc'),
  ], 0);
  assert.equal(blocks.find((block) => block.text === 'Main Course')?.align, 'center');
});

test('a centred one-line heading edited in place keeps its centre; a multi-object line is redrawn', () => {
  const [heading] = page(run(0, 'Annual Report', 256, 100, 100, 20, 'head'));
  assert.equal(heading.align, 'center');
  const measure = (text: string, size: number) => text.length * size * 0.5;
  const plan = planBlockEdit(heading, 'Annual Report 2026', { measure, maxU: 612 });
  assert.equal(plan.mode, 'direct');
  assert.equal(plan.mode === 'direct' && plan.runEdits[0].anchor, 'center');

  // The same heading drawn as two text objects cannot be moved as one.
  const split = buildTextBlocks([
    run(0, 'Annual', 256, 100, 60, 20, 'head'),
    run(4, 'Report', 321, 100, 35, 20, 'head'),
    run(1, 'Body text runs the full measure of the page from margin to margin here.', 72, 160, 468),
    run(2, 'A second line of the same paragraph also fills the measure completely.', 72, 174, 468),
  ], 0).find((block) => block.text.startsWith('Annual'))!;
  assert.equal(split.align, 'center');
  assert.equal(planBlockEdit(split, 'Annual Report 2026', { measure, maxU: 612 }).mode, 'reflow');
});

test('text wrapped round a picture splits where its left edge moves, so a redraw keeps off the picture', () => {
  const beside = ['December has arrived,', 'bringing with it a sense', 'of unity, joy, and', 'community spirit. With'];
  const below = ['the air, it is a time to cherish the bonds that tie us', 'together as neighbors and friends! I am looking', 'forward to celebrating this festive season.'];
  const blocks = buildTextBlocks([
    ...beside.map((text, index) => run(index, text, 140, 100 + index * 13, 100, 10)),
    ...below.map((text, index) => run(10 + index, text, 30, 100 + (beside.length + index) * 13, 210, 10)),
  ], 0);
  assert.deepEqual(blocks.map((block) => block.lines.length), [4, 3]);
  assert.equal(blocks[1].padLeft, 0);
  assert.equal(blocks[0].left, 140);

  // A first-line indent is still one paragraph.
  const indented = buildTextBlocks([
    run(0, 'An indented first line opens', 50, 100, 190, 10),
    ...below.map((text, index) => run(1 + index, text, 30, 113 + index * 13, 210, 10)),
  ], 0);
  assert.equal(indented.length, 1);
});

test('a slanted or condensed text matrix is read as a slant and a horizontal scale', async () => {
  const { textMatrixShape } = await import('../../services/pdfTextBlocks.ts');
  const { measureParagraphText } = await import('../../services/pdfParagraphLayout.ts');
  assert.deepEqual(textMatrixShape([12, 0, 2.4, 12, 0, 0]), { skew: 0.2 });
  assert.deepEqual(textMatrixShape([14.2, 0, 0, 15, 0, 0]), { hScale: 0.947 });
  assert.deepEqual(textMatrixShape([12, 0, 0, 12, 0, 0]), {});
  // A quarter-turned matrix keeps its shape relative to its own baseline.
  assert.deepEqual(textMatrixShape([0, 12, -12, 2.4, 0, 0]), { skew: 0.2 });
  const plain = measureParagraphText('Loper', { family: 'TimesRoman' }, 15);
  assert.ok(Math.abs(measureParagraphText('Loper', { family: 'TimesRoman', hScale: 0.947 }, 15) - plain * 0.947) < 1e-6);
});

test('Century Gothic and other Gothic faces are sans-serif; Century Schoolbook stays serif', async () => {
  const { classifyFont } = await import('../../services/pdfFontResolution.ts');
  assert.equal(classifyFont({ psName: 'ABCDEF+CenturyGothic', fallbackFamily: 'serif' }), 'sans-serif');
  assert.equal(classifyFont({ psName: 'CenturyGothic-Bold', fallbackFamily: 'serif' }), 'sans-serif');
  assert.equal(classifyFont({ psName: 'FranklinGothic-Medium', fallbackFamily: 'serif' }), 'sans-serif');
  assert.equal(classifyFont({ psName: 'CenturySchoolbook', fallbackFamily: 'sans-serif' }), 'serif');
});

test('a navigation row of separately drawn items is one paragraph per item', () => {
  const items = ['Overview', 'Features', 'Control', 'Labels'];
  const sources: PositionedTextSource[] = [];
  let x = 400;
  items.forEach((text, index) => {
    sources.push(run(index * 2, text, x, 100, text.length * 9, 18));
    x += text.length * 9;
    if (index < items.length - 1) {
      sources.push(run(index * 2 + 1, ' ', x, 100, 30, 18));
      x += 30;
    }
  });
  const blocks = buildTextBlocks(sources, 0);
  assert.deepEqual(blocks.map((block) => block.text), items);
});

test('table rows separated by a border are separate paragraphs, even at an even pitch', () => {
  const rows = ['Employee name:', 'Date of birth:', 'Name of award:'];
  const items = rows.map((text, index) => run(index, text, 72, 100 + index * 16, 90, 11));
  assert.equal(buildTextBlocks(items, 0).length, 1, 'without rules the rows read as one paragraph');
  const rules = rows.slice(1).map((_, index) => ({ x0: 66, x1: 300, y: 100 + index * 16 + 8 }));
  assert.equal(buildTextBlocks(items, 0, rules).length, 3);
  // Rules under only some rows (a cell whose text wraps) keep the column one paragraph.
  assert.equal(buildTextBlocks(items, 0, rules.slice(0, 1)).length, 1);
  // An underline just under a baseline does not split a paragraph.
  const underlines = rows.map((_, index) => ({ x0: 72, x1: 162, y: 100 + index * 16 + 1.5 }));
  assert.equal(buildTextBlocks(items, 0, underlines).length, 1);
});

test('a two-line paragraph beside justified ones, filling their measure, is justified', () => {
  const justified = [0, 1, 2].map((index) => run(10 + index, 'A justified line that fills the whole measure.', 72, 100 + index * 14, 400));
  const twoLines = [
    run(20, 'Another paragraph whose first line also fills it.', 72, 190, 400),
    run(21, 'And ends short.', 72, 204, 90),
  ];
  const blocks = buildTextBlocks([...justified, run(13, 'Its last line.', 72, 142, 80), ...twoLines], 0);
  assert.equal(blocks[0].align, 'justify');
  assert.equal(blocks.find((block) => block.text.startsWith('Another'))?.align, 'justify');
});

test('justified text beside a picture on the right splits where the lines grow past it', () => {
  const beside = ['Justified beside a picture on', 'its right, every line ends on', 'one edge until the picture', 'ends, and only then'];
  const below = ['and then the lines run the full width of the column beyond it', 'and keep doing so until the paragraph', 'ends.'];
  const blocks = buildTextBlocks([
    ...beside.map((text, index) => run(index, text, 72, 100 + index * 13, 150, 10)),
    ...below.map((text, index) => run(10 + index, text, 72, 100 + (beside.length + index) * 13, index === 2 ? 30 : 300, 10)),
  ], 0);
  assert.deepEqual(blocks.map((block) => block.lines.length), [4, 3]);
});

test('a heading centred on the page is centred even when the other text is off to one side', () => {
  const blocks = buildTextBlocks([
    run(0, 'RAMSEY COUNTY', 230, 200, 150, 36, 'head'),
    run(1, 'COMPREHENSIVE', 226, 300, 145, 36, 'head'),
    run(2, 'Notes printed in a narrow column on the left side of the page.', 40, 500, 260),
    run(3, 'A second line of those notes, still in the left column.', 40, 514, 240),
  ], 0, [], 612);
  assert.equal(blocks.find((block) => block.text === 'RAMSEY COUNTY')?.align, 'center');
});

// Found in a TI datasheet header: an append in place ran over the next paragraph on the same row.
test('an in-place append stops at another paragraph on the same row and is redrawn instead', () => {
  const [block] = buildTextBlocks([run(0, 'LM358, LM358A,', 400, 100, 70)], 0);
  const measure = (text: string, size: number) => text.length * size * 0.5;
  assert.equal(planBlockEdit(block, 'LM358, LM358A, Zephyr', { measure, maxU: 600 }).mode, 'direct');
  const plan = planBlockEdit(block, 'LM358, LM358A, Zephyr', { measure, maxU: 600, rowLimitU: () => 475 });
  assert.equal(plan.mode, 'reflow');
  assert.match(plan.mode === 'reflow' ? plan.reason : '', /text beside it/);
});

test('a rotated centred line drawn in pieces is still rewritten in place, since it cannot be redrawn', () => {
  const [block] = buildTextBlocks([run(0, 'Annual', 256, 100, 60, 20), run(1, 'Report', 321, 100, 35, 20)], 0);
  const rotated = { ...block, align: 'center' as const, angle: Math.PI / 2 };
  const measure = (text: string, size: number) => text.length * size * 0.5;
  assert.equal(planBlockEdit(rotated, 'Annual Reports', { measure }).mode, 'direct');
});

test('a one-line label on the left margin stays left even when a neighbour ends where it does', () => {
  const blocks = buildTextBlocks([
    run(0, 'Party No. 1 (Landlord)', 72, 200, 177, 17),
    run(1, 'Mr. Somebody, residing at', 140, 240, 109),
    run(2, 'A long line of body text that runs across the page from margin to margin.', 72, 300, 450),
  ], 0, [], 595);
  assert.equal(blocks.find((block) => block.text.startsWith('Party'))?.align, 'left');
});

test('a solitary rightmost cover label does not set its own margin, but a page-centred title still centres', () => {
  const blocks = buildTextBlocks([
    run(0, 'SEGURO FIDELIDADE', 114, 725, 211, 21),
    run(1, 'CONDIÇÕES GERAIS - 002', 406.063, 720, 123.61, 10),
    run(2, 'Footer', 34, 809, 467, 7),
    run(3, 'Centred', 247.638, 280, 100, 20),
  ], 0, [], 595.276);
  assert.equal(blocks.find(b => b.text.includes('GERAIS'))?.align, 'left');
  assert.equal(blocks.find(b => b.text === 'Centred')?.align, 'center');
});
