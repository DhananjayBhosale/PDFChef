import assert from 'node:assert/strict';
import test from 'node:test';
import { pageForKey, stepForTap, WheelSteps } from '../../components/UI/pageSteps.ts';

test('the keys turn to the page they name, and stop at the ends', () => {
  assert.equal(pageForKey('ArrowRight', 0, 9, false), 1);
  assert.equal(pageForKey('ArrowLeft', 0, 9, false), null);
  assert.equal(pageForKey('PageDown', 7, 9, false), 8);
  assert.equal(pageForKey('PageDown', 8, 9, false), null);
  assert.equal(pageForKey('Home', 5, 9, false), 0);
  assert.equal(pageForKey('End', 5, 9, false), 8);
  assert.equal(pageForKey('End', 8, 9, false), null);
  assert.equal(pageForKey('a', 5, 9, false), null);
});

test('in a right-to-left language the arrows go the way the pages run', () => {
  assert.equal(pageForKey('ArrowLeft', 0, 9, true), 1);
  assert.equal(pageForKey('ArrowRight', 1, 9, true), 0);
  assert.equal(pageForKey('PageDown', 1, 9, true), 2);
});

test('a tap at a side turns, one in the middle does not', () => {
  assert.deepEqual([0.1, 0.5, 0.9].map((x) => stepForTap(x, false)), [-1, 0, 1]);
  assert.deepEqual([0.1, 0.5, 0.9].map((x) => stepForTap(x, true)), [1, 0, -1]);
});

/** Feeds [delta, ms after the last one] and gives the pages turned. */
const turns = (moves: Array<[number, number]>) => {
  const steps = new WheelSteps();
  let at = 0;
  return moves.reduce((sum, [delta, wait]) => { at += wait; return sum + Math.abs(steps.step(delta, at)); }, 0);
};

test('a trackpad push that rolls on for a second turns one page', () => {
  const push: Array<[number, number]> = Array.from({ length: 60 }, (_, index) => [Math.max(1, Math.round(60 * 0.93 ** index)), 16]);
  assert.equal(turns(push), 1);
  assert.equal(turns([...push, [60, 400], [60, 16]]), 2, 'a push after a rest is a new one');
});

test('each notch of a mouse wheel turns a page, at a pace that can be followed', () => {
  assert.equal(turns([[100, 0], [100, 350], [100, 350]]), 3);
  assert.equal(turns([[100, 0], [100, 40], [100, 40], [100, 40]]), 1);
});

test('a push the other way turns back at once', () => {
  const steps = new WheelSteps();
  assert.equal(steps.step(100, 0), 1);
  assert.equal(steps.step(-100, 50), -1);
});

test('a small nudge does not turn a page', () => {
  assert.equal(turns([[10, 0], [10, 16], [10, 16]]), 0);
});
