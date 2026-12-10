import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SHOWN_DOCUMENT_LOADS,
  SHOWN_PAGE_REDRAWS,
  drawingsMatch,
  pageDrawingsMatch,
  pageDrawingsMatchInLoads,
} from '../../services/pageDrawingMatch.ts';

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

// Review pdfchef-followups-3, must-fix 1: a changed character on a scanned page moved pixels by
// as little as 3 levels in 255, and a 16-level tolerance saved it. Drawings match only exactly.
test('drawings match only when every pixel is the same', () => {
  assert.equal(drawingsMatch(white(), white()), true);
  assert.equal(drawingsMatch(white(), nudged(1, 1)), false);
  assert.equal(drawingsMatch(white(), nudged(3)), false);
  assert.equal(drawingsMatch(white(), nudged(16)), false);
  assert.equal(drawingsMatch(white(), boxed()), false);
  assert.equal(drawingsMatch(white(), new Uint8ClampedArray(63 * 4).fill(255)), false);
});

const drawer = (drawings: Uint8ClampedArray[]) => {
  let calls = 0;
  const draw = async () => drawings[Math.min(calls++, drawings.length - 1)];
  return { draw, calls: () => calls };
};

test('a page is drawn again while its drawings differ, and matches when any pair matches', async () => {
  // The first drawing of one document is off by a few levels; the second matches.
  const one = drawer([nudged(3), white()]);
  const other = drawer([white()]);
  assert.equal(await pageDrawingsMatch(one.draw, other.draw), true);
  assert.equal(one.calls(), 2);

  // Drawn once each when they match at once.
  const quick = drawer([white()]);
  assert.equal(await pageDrawingsMatch(quick.draw, drawer([white()]).draw), true);
  assert.equal(quick.calls(), 1);

  // A changed page never matches: each document is drawn 1 + SHOWN_PAGE_REDRAWS times, then refused.
  const changed = drawer([boxed()]);
  const original = drawer([white()]);
  assert.equal(await pageDrawingsMatch(changed.draw, original.draw), false);
  assert.equal(changed.calls(), 1 + SHOWN_PAGE_REDRAWS);
  assert.equal(original.calls(), 1 + SHOWN_PAGE_REDRAWS);

  // A page a few levels off in every drawing is changed too.
  assert.equal(await pageDrawingsMatch(drawer([nudged(3)]).draw, drawer([white()]).draw), false);
});

/** Loads that each draw one document's page one fixed way, as pdf.js did on issue12337.pdf. */
const loader = (perLoad: [Uint8ClampedArray, Uint8ClampedArray][]) => {
  let loads = 0;
  let open = 0;
  let closed = 0;
  const loadAgain = async () => {
    const [one, other] = perLoad[Math.min(loads++, perLoad.length - 1)];
    open += 1;
    return {
      drawOne: async () => one,
      drawOther: async () => other,
      close: async () => { closed += 1; open -= 1; },
    };
  };
  return { loadAgain, loads: () => loads, open: () => open, closed: () => closed };
};

test('a page whose drawings differ for a whole load is compared again in fresh loads', async () => {
  // The first load draws both documents' page a different way in every drawing; the next load
  // draws them the same.
  const fresh = loader([[nudged(5), nudged(5)]]);
  assert.equal(await pageDrawingsMatchInLoads(drawer([nudged(3)]).draw, drawer([white()]).draw, fresh.loadAgain), true);
  assert.equal(fresh.loads(), 1);
  assert.equal(fresh.open(), 0);

  // No fresh load when the open documents already match.
  const unused = loader([[white(), white()]]);
  assert.equal(await pageDrawingsMatchInLoads(drawer([white()]).draw, drawer([white()]).draw, unused.loadAgain), true);
  assert.equal(unused.loads(), 0);

  // A changed page differs in every load: SHOWN_DOCUMENT_LOADS loads in all, each fresh one closed.
  const stale = loader([[boxed(), white()]]);
  assert.equal(await pageDrawingsMatchInLoads(drawer([boxed()]).draw, drawer([white()]).draw, stale.loadAgain), false);
  assert.equal(stale.loads(), SHOWN_DOCUMENT_LOADS - 1);
  assert.equal(stale.closed(), SHOWN_DOCUMENT_LOADS - 1);
  assert.equal(stale.open(), 0);

  // A drawing from one load may match the other document's drawing from another load: here one
  // document draws the page one way only in the first load, the other only in the second.
  const crossed = loader([[nudged(3), white()]]);
  assert.equal(await pageDrawingsMatchInLoads(drawer([white()]).draw, drawer([nudged(3)]).draw, crossed.loadAgain), true);
  assert.equal(crossed.loads(), 1);

  // Still exact: a page a few levels off in every drawing of every load never matches.
  const offEverywhere = loader([[nudged(3), white()]]);
  assert.equal(await pageDrawingsMatchInLoads(drawer([nudged(3)]).draw, drawer([white()]).draw, offEverywhere.loadAgain), false);
  assert.equal(offEverywhere.loads(), SHOWN_DOCUMENT_LOADS - 1);

  // A fresh load that fails is not a match; the error reaches the caller, which refuses the file.
  await assert.rejects(pageDrawingsMatchInLoads(
    drawer([boxed()]).draw, drawer([white()]).draw, async () => { throw new Error('load failed'); },
  ), /load failed/);
});
