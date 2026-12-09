import assert from 'node:assert/strict';
import test from 'node:test';
import { SHOWN_PAGE_REDRAWS, SHOWN_PIXEL_SLACK, drawingsMatch, pageDrawingsMatch } from '../../services/pageDrawingMatch.ts';

const white = () => new Uint8ClampedArray(64 * 4).fill(255);
const nudged = (by: number, pixels = 9) => {
  const drawing = white();
  for (let index = 0; index < pixels; index += 1) drawing[index * 4] = 255 - by;
  return drawing;
};
const boxed = () => {
  const drawing = white();
  for (let index = 0; index < 40 * 4; index += 1) if (index % 4 !== 3) drawing[index] = 0;
  return drawing;
};

// Review pdfchef-followups-2, must-fix: pdf.js drew pages of honest files a few levels apart.
test('drawings a few levels apart match; a box drawn on the page does not', () => {
  assert.equal(drawingsMatch(white(), white()), true);
  assert.equal(drawingsMatch(white(), nudged(3)), true);
  assert.equal(drawingsMatch(white(), nudged(SHOWN_PIXEL_SLACK)), true);
  assert.equal(drawingsMatch(white(), nudged(SHOWN_PIXEL_SLACK + 1, 1)), false);
  assert.equal(drawingsMatch(white(), boxed()), false);
  assert.equal(drawingsMatch(white(), new Uint8ClampedArray(63 * 4).fill(255)), false);
});

const drawer = (drawings: Uint8ClampedArray[]) => {
  let calls = 0;
  const draw = async () => drawings[Math.min(calls++, drawings.length - 1)];
  return { draw, calls: () => calls };
};

test('a page is drawn again while its drawings differ, and matches when any pair matches', async () => {
  // The first drawing of one document is off by far more than the slack; the second matches.
  const one = drawer([nudged(200), white()]);
  const other = drawer([white()]);
  assert.equal(await pageDrawingsMatch(one.draw, other.draw), true);
  assert.equal(one.calls(), 2);

  // Drawn once each when they match at once.
  const quick = drawer([white()]);
  assert.equal(await pageDrawingsMatch(quick.draw, drawer([nudged(2)]).draw), true);
  assert.equal(quick.calls(), 1);

  // A changed page never matches: each document is drawn 1 + SHOWN_PAGE_REDRAWS times, then refused.
  const changed = drawer([boxed()]);
  const original = drawer([white()]);
  assert.equal(await pageDrawingsMatch(changed.draw, original.draw), false);
  assert.equal(changed.calls(), 1 + SHOWN_PAGE_REDRAWS);
  assert.equal(original.calls(), 1 + SHOWN_PAGE_REDRAWS);
});
