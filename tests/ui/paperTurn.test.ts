import assert from 'node:assert/strict';
import test from 'node:test';
import { PAPER, foldAt, pullTo } from '../../components/UI/pageCurl.ts';
import { splitGaps } from '../../components/Tools/splitGaps.ts';

const near = (a: number, b: number, by = 0.01) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);

test('a sheet starts flat, leaning at one corner, and ends off the page, straight', () => {
  const [width, height] = [300, 424];
  for (const corner of [1, -1]) {
    const start = foldAt(0, width, height, corner);
    near(start.over, 0);
    assert.ok(start.y * corner > 0, 'it is lifted by the corner that was pulled');
    const end = foldAt(1, width, height, corner);
    near(end.y, 0);
    near(end.x, 1);
    assert.ok(end.lift < -end.radius, 'nothing of it is left on the page');
    let last = -1;
    for (let t = 0; t <= 1; t += 0.05) {
      const { over, radius, x, y } = foldAt(t, width, height, corner);
      assert.ok(over > last, 'it only ever goes on');
      assert.ok(radius > 0 && radius <= width * PAPER.radius + 0.001);
      near(Math.hypot(x, y), 1, 1e-9);
      last = over;
    }
  }
});

test('a pull carries the sheet with the finger, both ways, and never past its ends', () => {
  const page = { width: 300, height: 424 };
  assert.equal(pullTo(0, 212, page, true), 0);
  assert.equal(pullTo(-50, 212, page, true), 0, 'the finger went back past where it started');
  assert.equal(pullTo(0, 212, page, false), 1);
  near(pullTo(5000, 212, page, true), 1);
  assert.equal(pullTo(5000, 212, page, false), 0);
  assert.ok(pullTo(150, 212, page, false) < 0.5);
  // At half height the fold is upright: the edge in the finger, the fold halfway between it and where it was, and the roll.
  for (const travel of [60, 150, 260]) {
    const { lift, radius } = foldAt(pullTo(travel, 212, page, true), 300, 424, 0);
    const past = 300 - lift;
    near(past < Math.PI * radius ? past - radius * Math.sin(past / radius) : 2 * past - Math.PI * radius, travel, 0.5);
  }
  // Wherever the finger is on the page, the sheet only ever goes on with it, without a jump.
  for (const y of [10, 212, 400]) {
    let last = 0;
    for (let travel = 5; travel <= 300; travel += 5) {
      const t = pullTo(travel, y, page, true);
      assert.ok(t >= last && t - last < 0.22, `${last} to ${t} at ${travel} px, ${y} px down`);
      last = t;
    }
  }
});

test('Split draws the pages of one file together and opens a gap before the next', () => {
  // 8 pages, 4 to a row, 2 pages a file, 12 px between tiles.
  const tiles = splitGaps(8, [0, 1, 2, 3, 4, 5, 6, 7], 2, 4, 12);
  assert.deepEqual(tiles.map(({ prev, next }) => (prev ? 1 : 0) + (next ? 2 : 0)), [2, 1, 2, 1, 2, 1, 2, 1]);
  // What two joins give up (9 px each) goes to the one gap between files; the row keeps its width.
  assert.deepEqual(tiles.slice(0, 4).map((tile) => tile.shift), [0, -9, 9, 0]);
  assert.deepEqual(tiles.slice(4).map((tile) => tile.shift), [0, -9, 9, 0]);
});

test('a file that runs over the end of a row, a page left out and a row of one file', () => {
  const three = splitGaps(6, [0, 1, 2, 3, 4, 5], 3, 2, 12);
  // Row 2 holds pages 3 and 4 of two files: nothing to close, nothing to open.
  assert.deepEqual(three.slice(2, 4).map((tile) => tile.shift), [0, 0]);
  assert.deepEqual(three.map((tile) => tile.next), [true, true, false, true, true, false]);
  // Page 3 (index 2) is not included: its neighbours are not joined across it.
  const left = splitGaps(4, [0, 1, 3], 2, 4, 12);
  assert.deepEqual(left.map((tile) => tile.next), [true, false, false, false]);
  // One file across the whole row stays in the middle of it.
  const whole = splitGaps(3, [0, 1, 2], 3, 3, 12);
  assert.deepEqual(whole.map((tile) => tile.shift), [9, 0, -9]);
  assert.equal(splitGaps(0, [], 2, 4, 12).length, 0);
});
