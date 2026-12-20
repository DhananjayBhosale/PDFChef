import assert from 'node:assert/strict';
import test from 'node:test';

import { buildTextBlocks, paragraphBoundaryOptions, type PositionedTextSource } from '../../services/pdfTextBlocks.ts';

const run = (
  itemIndex: number, text: string, x: number, y: number, width: number,
  fontSize = 10, fontKey = 'body',
): PositionedTextSource => ({
  itemIndex, text, x, y, width, fontSize, fontKey,
  angle: 0, blank: false, endsLine: false,
});

test('an indented sequence of narrow rows stays separate from its heading and later prose', () => {
  // Synthetic geometry: drawn markers need not exist in the extractable text layer. These rows
  // share paragraph-like leading and overlapping bounds, but have their own narrow text column.
  const rows = ['Red', 'Tan', 'Ash', 'Fir', 'Ox', 'Elm'];
  const items = [
    run(0, 'Feature summary', 201, 274, 50, 8.8, 'heading'),
    ...rows.map((text, index) => run(index + 1, text, 219.5, 292 + index * 19.75, 16 - index * 0.8, 9.8, 'list')),
    run(7, 'A separate sentence explains the result of this feature.', 201, 415, 196, 9.9),
    run(8, 'It continues on a second line.', 201, 434.75, 140, 9.9),
  ];

  const blocks = buildTextBlocks(items, 1);
  assert.deepEqual(blocks.map(block => block.lines.length), [1, 1, 1, 1, 1, 1, 1, 2]);
  assert.equal(blocks[0].text, 'Feature summary');
  assert.deepEqual(blocks.slice(1, 7).map(block => block.text), rows);
  assert.match(blocks[7].text, /^A separate sentence.*\nIt continues/);
  assert.deepEqual(blocks[7].lines.map(line => [line.u0, line.v]), [[201, 415], [201, 434.75]]);
});

test('ordinary paragraphs retain a short final line and mixed runs', () => {
  const blocks = buildTextBlocks([
    run(0, 'An ordinary paragraph with', 72, 100, 130),
    run(1, 'emphasis', 206, 100, 45, 10, 'bold'),
    run(2, 'continues with another full line of body text', 72, 114, 190),
    run(3, 'ends.', 72, 128, 23),
  ], 0);

  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].lines.length, 3);
  assert.deepEqual(blocks[0].lines[0].runs.filter(entry => entry.itemIndex >= 0).map(entry => entry.fontKey), ['body', 'bold']);
  assert.deepEqual(blocks[0].lines.map(line => line.v), [100, 114, 128]);
});

test('narrow text with no contrasting surrounding geometry remains one paragraph', () => {
  const blocks = buildTextBlocks([
    run(0, 'We', 72, 100, 15),
    run(1, 'can', 72, 114, 17),
    run(2, 'do', 72, 128, 13),
    run(3, 'it.', 72, 142, 10),
  ], 0);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].lines.length, 4);
});

test('short endings alone do not split an ordinary paragraph', () => {
  const blocks = buildTextBlocks([
    run(0, 'A full line starts a deliberately tapered paragraph', 72, 100, 230),
    run(1, 'and', 72, 114, 17),
    run(2, 'ends', 72, 128, 22),
    run(3, 'here.', 72, 142, 24),
  ], 0);
  assert.equal(blocks.length, 1);
});

test('hanging indents and justified paragraphs retain their original grouping', () => {
  const blocks = buildTextBlocks([
    run(0, 'A hanging paragraph begins', 72, 100, 175),
    run(1, 'and continues at the body margin', 84, 114, 163),
    run(2, 'with its final line.', 84, 128, 90),
    run(3, 'A justified paragraph begins here', 72, 170, 180),
    run(4, 'and continues at the same measure', 72, 184, 180),
    run(5, 'and keeps the original line edges', 72, 198, 180),
  ], 0);

  assert.deepEqual(blocks.map(block => block.lines.length), [3, 3]);
  assert.equal(blocks[0].padLeft, 12);
  assert.equal(blocks[0].textIndent, -12);
  assert.equal(blocks[1].align, 'justify');
});

test('short rows are detected within their own column', () => {
  const items = [run(0, 'A heading', 72, 100, 70, 10, 'heading')];
  for (let index = 0; index < 4; index += 1) {
    items.push(run(1 + index * 2, ['Red', 'Tan', 'Ash', 'Fir'][index], 84, 120 + index * 20, 17, 10, 'list'));
    items.push(run(2 + index * 2, `The other column continues on line ${index + 1}`, 300, 120 + index * 20, 190));
  }
  items.push(run(9, 'A separate explanation follows the list.', 72, 200, 190));
  const blocks = buildTextBlocks(items, 0);

  assert.equal(blocks.filter(block => block.left === 84).length, 4);
  const otherColumn = blocks.find(block => block.left === 300);
  assert.equal(otherColumn?.lines.length, 4);
});

// Found on a phone with a Google Docs export: every bullet item merged into one paragraph that
// contained its "●" bullets, and any edit that moved a line was then refused.
test('a Google Docs bullet list gives each item its own paragraph, without its bullet', () => {
  const items: PositionedTextSource[] = [];
  const item = (index: number, lines: string[], y: number) => {
    items.push(run(items.length, '●', 90, y, 7.2, 12, 'bullet'));
    items.push(run(items.length, ' ', 97.2, y, 0.9, 12, 'body'));
    lines.forEach((text, line) => items.push(run(items.length, text, 108, y + line * 14, 300, 12, 'body')));
  };
  items.push(run(0, 'The list below has three items.', 72, 72, 200, 12, 'body'));
  item(0, ['First item'], 100);
  item(1, ['Second item that wraps onto', 'a second line'], 114);
  item(2, ['Third item'], 142);
  items.push(run(items.length, 'A paragraph after the list.', 72, 170, 180, 12, 'body'));

  const blocks = buildTextBlocks(items, 0);
  assert.deepEqual(blocks.map((block) => block.text), [
    'The list below has three items.',
    'First item',
    'Second item that wraps onto\na second line',
    'Third item',
    'A paragraph after the list.',
  ]);
});

test('a symbol-font bullet and a numbered marker are split off the same way', () => {
  const blocks = buildTextBlocks([
    run(0, '', 90, 100, 5, 11, 'symbol'),
    run(1, 'Private-use bullet item', 108, 100, 140, 11, 'body'),
    run(2, '2.', 90, 114, 9, 11, 'body'),
    run(3, 'Numbered item', 108, 114, 90, 11, 'body'),
  ], 0);
  assert.deepEqual(blocks.map((block) => block.text), ['Private-use bullet item', 'Numbered item']);
});

test('a dash followed by only a word space keeps its place in the text', () => {
  const blocks = buildTextBlocks([
    run(0, 'A sentence that runs on and then', 72, 100, 200, 12, 'body'),
    run(1, '\u2013', 72, 114, 6, 12, 'body'),
    run(2, 'carries on after a dash.', 81, 114, 150, 12, 'body'),
  ], 0);
  assert.ok(blocks.some((block) => block.text.includes('\u2013')), blocks.map((block) => block.text).join(' | '));
});

// Found on a phone: a heading set a little apart took the first line of the paragraph under it,
// and the rest became a paragraph of its own. A highlighted run crossing that false edge then
// could not be removed, so the edited paragraph could not be saved.
test('a heading set apart from its paragraph does not take the paragraph\'s first line', () => {
  const blocks = buildTextBlocks([
    run(0, 'Nothing Headphone (1):', 72, 100, 110, 10, 'bold'),
    run(1, 'The full review and news embargo will be in effect until', 72, 116.25, 300),
    run(2, '18.30 BST / 19.30 CEST / 13.30 EDT / 23.00 IST, or when the', 72, 126.25, 300),
    run(3, '(whichever comes first), or at an alternative date or time', 72, 136.25, 300),
    run(4, 'time.', 72, 146.25, 24),
  ], 0);

  assert.deepEqual(blocks.map(block => block.lines.length), [1, 4]);
  assert.equal(blocks[0].text, 'Nothing Headphone (1):');
  assert.match(blocks[1].text, /^The full review.*\n18\.30 BST/);
});

// Review N-19: column edges at 101.2 and 101.3 pt fell into two fixed 2.5 pt buckets, so neither
// edge recurred and the two columns stayed one paragraph.
test('a column edge that straddles a bucket line still splits the table', () => {
  const items: PositionedTextSource[] = [];
  [101.2, 101.3].forEach((x, row) => {
    const y = 100 + row * 14;
    items.push(
      run(row * 3, 'Name', 50, y, x - 57),
      { ...run(row * 3 + 1, ' ', x - 7, y, 7), blank: true },
      run(row * 3 + 2, row ? 'Bob' : 'Alice', x, y, 22),
    );
  });
  assert.deepEqual(buildTextBlocks(items, 1).map(block => block.text), ['Name\nName', 'Alice\nBob']);
});

test('aligned gaps on unrelated rows cannot split the middle of ordinary prose', () => {
  const items: PositionedTextSource[] = [];
  for (const [row, y, gap] of [[0, 100, 7], [1, 114, 3], [2, 250, 7]]) {
    items.push(run(row * 3, 'Some words', 50, y, 60 - gap),
      { ...run(row * 3 + 1, ' ', 110 - gap, y, gap), blank: true },
      run(row * 3 + 2, 'in a sentence', 110, y, 72));
  }
  const blocks = buildTextBlocks(items, 0);
  assert.deepEqual(blocks.flatMap(block => block.lines.map(line => line.text)), Array(3).fill('Some words in a sentence'));
});

test('ordinary Courier word spaces do not turn a paragraph into columns', () => {
  const items: PositionedTextSource[] = [];
  ['Team A agreed to pay', 'the fee by next week', 'and Team A will sign'].forEach((text, row) => {
    let x = 50;
    for (const word of text.split(/( )/)) {
      items.push({ ...run(items.length, word, x, 100 + 14 * row, word.length * 6), blank: word === ' ' });
      x += word.length * 6;
    }
  });
  assert.deepEqual(buildTextBlocks(items, 0).map(block => block.text), ['Team A agreed to pay\nthe fee by next week\nand Team A will sign']);
});

test('adjacent justified rows use gaps between words even when a reported space spans the whole line', () => {
  const items: PositionedTextSource[] = [];
  for (const y of [100, 114, 128]) {
    items.push(run(items.length, 'The new', 50, y, 53),
      { ...run(items.length + 1, ' ', 103, y, 270), blank: true },
      run(items.length + 2, 'terms apply today', 112, y, 95, 10, 'bold'));
  }
  assert.deepEqual(buildTextBlocks(items, 0).map(b => b.text), [Array(3).fill('The new terms apply today').join('\n')]);
});

test('successive amounts and lines with leaders are separate entries', () => {
  const rows = ['$1,200.00', '$2,000.00', 'Apples ........ 5', 'Pears ........ 6'];
  const blocks = buildTextBlocks(rows.map((text, i) => run(i, text, 50, i < 2 ? 100 + i * 14 : 200 + i * 14, 80)), 0);
  assert.deepEqual(blocks.map(b => b.text), rows);
});

test('parallel form questions do not turn into one paragraph', () => {
  const items = [run(0, 'Are you a member?', 50, 100, 140), run(1, 'Have you paid?', 50, 115, 110)];
  assert.equal(buildTextBlocks(items, 0).length, 2);
});

test('a ragged letter can have a lone date on the mirror of its left margin', () => {
  const blocks = buildTextBlocks([
    run(0, '19 December 2026', 440, 100, 100, 12),
    run(1, 'Dear Ms Rao,', 72, 150, 70, 12),
    run(2, 'Thank you for your letter about the renewal of the policy.', 72, 180, 430, 12),
    run(3, 'We have looked at the papers you sent and agree with you.', 72, 194, 415, 12),
    run(4, 'A cheque is enclosed.', 72, 208, 120, 12),
  ], 0, [], 612);
  assert.equal(blocks[0].align, 'right');
});

test('one fixed-pitch space joins words, wide recurring gaps divide columns', () => {
  let i = 0;
  const rows = [['Customer', 'name', 'Asha', 'Rao'], ['Billing', 'city', 'Pune', 'West'], ['Account', 'type', 'Savings', 'Plus']];
  const blocks = buildTextBlocks(rows.flatMap(([a, b, c, d], row) => {
    let col = 0;
    return [a, ' ', b, ' '.repeat(23 - a.length - b.length), c, ' ', d].map(text => {
      const item = run(i++, text, 72 + col * 6, 100 + row * 12, text.length * 6, 10, 'cour');
      col += text.length;
      return item;
    });
  }), 0);
  assert.deepEqual(blocks.map(b => b.text), ['Customer name\nBilling city\nAccount type', 'Asha Rao\nPune West\nSavings Plus']);
});

test('a table boundary applies to its header and its rows', () => {
  const rows = [['Name of applicant', 'Home address here', 'City name'], ['Asha Rao Kulkarni', 'Twelve MG Road', 'Pune city'],
    ['Vikram Shah Mehta', 'Nine Park Street', 'Kolkata west']];
  const blocks = buildTextBlocks(rows.flatMap(([a, b, c], row) => {
    const y = 200 + 12 * row, i = 5 * row;
    return [run(i, a, 72, y, 80), run(i + 1, ' ', 152, y, 2.5), run(i + 2, b, 164, y, [85, 70, 72][row]),
      run(i + 3, ' ', 249, y, 2.5), run(i + 4, c, 261, y, 45)];
  }), 0);
  assert.deepEqual(blocks.map(b => b.lines[0].text), rows[0]);
});

test('full rows ending in questions stay together, splitting a heading preserves both centres', () => {
  const blocks = buildTextBlocks([
    run(0, 'When the committee met again it asked who would pay for the repairs?', 72, 300, 330),
    run(1, 'and whether the tenants had been told, and if so by whom and when?', 72, 312, 328),
    run(2, 'Nobody at the meeting could answer either question that evening.', 72, 324, 300),
    run(3, 'ANNUAL GENERAL MEETING OF THE SOCIETY', 156, 400, 300, 14, 'h'),
    run(4, 'NOTICE TO MEMBERS', 231, 418, 150, 14, 'h'),
  ], 0, [], 612);
  assert.equal(blocks[0].lines.length, 3);
  assert.deepEqual(paragraphBoundaryOptions(blocks, blocks[1]).split?.map(b => b.align), ['center', 'center']);
});

test('fixed-pitch prices and totals stay in their own columns across rows', () => {
  let i = 0;
  const items = [['Item', 'Qty', 'Price', 'Total'], ['Widget', '2', '10.00', '20.00'],
    ['Gadget', '5', '3.50', '17.50'], ['Sprocket', '1', '99.00', '99.00']].flatMap((cells, row) => {
    let column = 0;
    return cells.flatMap((word, index) => {
      const start = [0, 20, 30, 42][index];
      return [' '.repeat(start - column), word].filter(Boolean).map(text => {
        const item = run(i++, text, 72 + column * 6, 100 + row * 12, text.length * 6, 10, 'cour');
        column += text.length;
        return item;
      });
    });
  });
  const blocks = buildTextBlocks(items, 0);
  assert.equal(blocks.length, 4);
  assert.equal(blocks[2].text, 'Price\n10.00\n3.50\n99.00');
  assert.equal(blocks[3].text, 'Total\n20.00\n17.50\n99.00');
});
