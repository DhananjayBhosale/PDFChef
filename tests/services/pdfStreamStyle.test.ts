import { outlinedLetters } from '../../services/pdfTextBlocks.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { addInk, initialFill, nextFill, originalFill, spacedText, transferTag, type InkRun } from '../../services/pdfStreamStyle.ts';

test('named and unknown inks never collapse into the only device ink', () => {
  const runs: InkRun[] = [];
  addInk(runs, 'Total ', initialFill);
  addInk(runs, 'due ', initialFill);
  const spot = nextFill(nextFill(initialFill, 'cs', ['/Red'], true), 'scn', ['0.6'], false);
  addInk(runs, 'URGENT', spot);
  assert.equal(runs.length, 2);
  assert.equal(originalFill(runs, 'Total'), initialFill);
  assert.equal(originalFill(runs, 'URGENT'), spot);
  assert.equal(originalFill(runs, 'New'), undefined);
  assert.deepEqual(spot.values, [0.6]);
  assert.equal(spot.operator, 'scn');
  const privateSpace = nextFill(initialFill, 'cs', ['/InForm'], false);
  assert.deepEqual(nextFill(privateSpace, 'sc', ['1'], false).values, []);
  const blue = nextFill(nextFill({ ...initialFill, opacity: 0.3 }, 'cs', ['/DeviceRGB'], false), 'sc', ['0', '0', '1'], false);
  assert.deepEqual(blue.values, [0, 0, 1]);
  assert.equal(blue.opacity, 0.3);
  assert.equal(nextFill(blue, 'g', ['0'], false).opacity, 0.3);
});

test('move only the first tag per paragraph and none for an unchanged prefix', () => {
  const moved = new Set<number>();
  assert.equal(transferTag(moved, 3, true), false);
  assert.equal(transferTag(moved, 1, false), true);
  assert.equal(transferTag(moved, 1, false), false);
  assert.equal(transferTag(moved, 2, false), true);
  assert.deepEqual([...moved], [1, 2]);
});

test('a larger background may precede the text but overlapping lettering stays suspect', () => {
  const letters = Array.from('OLD', (unicode, i) => ({ unicode, em: 20, x0: 50 + i * 12, y0: 300,
    space: false, op: 3, x1: 62 + i * 12, y1: 300, dx: 1, dy: 0, invisible: false }));
  const pill = { op: 2, rect: [44, 293, 244, 319] as [number, number, number, number], edges: 10 };
  assert.equal(outlinedLetters([pill], letters), false);
  assert.equal(outlinedLetters([{ ...pill, rect: [46, 300, 90, 314] }], letters), true);
  const paths = letters.map(({ x0, x1 }) => ({ ...pill, rect: [x0, 300, x1, 315] as typeof pill.rect, edges: 5 }));
  assert.equal(outlinedLetters(paths.slice(0, 1), letters), false);
  assert.equal(outlinedLetters(paths, letters), true);
});

test('use real pair origins for unchanged ends of an edited word, excluding ligatures', async () => {
  const font = await (await PDFDocument.create()).embedFont(StandardFonts.Courier);
  const glyphs = Array.from('ABCDE', (unicode, i) => ({ unicode, em: 10, x0: [0, 5, 12, 18, 25][i], y0: 10,
    space: false, op: 0, x1: 1, y1: 10, dx: 1, dy: 0, invisible: false }));
  assert.equal(spacedText(glyphs, font, 'ABXDE', 10, 0)?.toString(), '[<41> 100 <42> <58> <44> -100 <45>] TJ');
  glyphs[0].unicode = 'fi';
  assert.equal(spacedText(glyphs, font, 'ABXDE', 10, 0), null);
});

test('separate areas of one colour keep their exact plate and tint after both rows change', () => {
  const spot = nextFill(nextFill(initialFill, 'cs', ['/Spot'], true), 'scn', ['0.6'], true);
  const black = nextFill(initialFill, 'k', ['0', '0', '0', '1'], true);
  for (const fill of [spot, black]) {
    const rows = [{ text: 'First row', fill }, { text: 'Second row', fill: { ...fill, values: [...fill.values] } }];
    assert.equal(originalFill(rows, 'All new', '#444444'), fill);
    assert.equal(originalFill(rows, 'Also changed', '#333333'), fill);
  }
});

test('a red replacement keeps its colour when the same word occurs earlier in black', () => {
  const red = nextFill(initialFill, 'rg', ['1', '0', '0'], true);
  const runs = [{ text: 'Was 45, now ', fill: initialFill }, { text: '40', fill: red }];
  assert.equal(originalFill(runs, '45', '#ff0101'), red);
  assert.equal(originalFill(runs, '45', '#010101'), initialFill);
  assert.equal(originalFill(runs, '45', '#0000ff'), undefined);
  const faded = runs.map(run => ({ ...run, fill: { ...run.fill, opacity: 0.3 } }));
  assert.equal(originalFill(faded, '45', '#ffb2b2'), faded[1].fill);
  assert.equal(originalFill(faded, '45', '#b2b2b2'), faded[0].fill);
});
