import assert from 'node:assert/strict';
import test from 'node:test';
import { inkColour, rgbaOf } from '../../services/pixelJobs.ts';

const page = (width: number, height: number, colour: (x: number, y: number) => number[]) => ({
  width,
  height,
  data: new Uint8ClampedArray(Array.from({ length: width * height }, (_, index) => [...colour(index % width, Math.floor(index / width)), 255]).flat()),
}) as unknown as ImageData;

test('the colour of the words in a box is read from what the words change on the page', () => {
  const paper = page(20, 10, () => [250, 240, 200]);
  // Red words at the left, near-black ones at the right, on the same yellow paper.
  const written = page(20, 10, (x, y) => (y !== 5 ? [250, 240, 200] : x < 8 ? [200, 10, 10] : x > 12 ? [40, 42, 45] : [250, 240, 200]));
  assert.equal(inkColour(written, paper, { x: 0, y: 0, w: 10, h: 10 }), 'C80A0A');
  assert.equal(inkColour(written, paper, { x: 12, y: 0, w: 8, h: 10 }), '000000', 'near black is black');
  assert.equal(inkColour(written, paper, { x: 0, y: 0, w: 10, h: 4 }), '000000', 'a box without words');
  assert.equal(inkColour(written, paper, { x: -5, y: -5, w: 13, h: 40 }), 'C80A0A', 'a box past the page');
});

test('grey and colour samples become canvas pixels', () => {
  const grey = new Uint8ClampedArray(8);
  rgbaOf(new Uint8Array([7, 200]), 1, grey);
  assert.deepEqual([...grey], [7, 7, 7, 255, 200, 200, 200, 255]);
  const colour = new Uint8ClampedArray(8);
  rgbaOf(new Uint8Array([1, 2, 3, 4, 5, 6]), 3, colour);
  assert.deepEqual([...colour], [1, 2, 3, 255, 4, 5, 6, 255]);
});
