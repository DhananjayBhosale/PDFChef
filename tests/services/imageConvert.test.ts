import assert from 'node:assert/strict';
import test from 'node:test';
import { ORIGINAL_SIZE_MAX_PIXELS, convertedDimensions, convertedName, isImageSize, keepsOriginal } from '../../services/imageConvert.ts';

test('a size is the long edge, never enlarged, and the shape is kept', () => {
  assert.deepEqual(convertedDimensions(4000, 3000, 1600), { width: 1600, height: 1200 });
  assert.deepEqual(convertedDimensions(3000, 4000, 1024), { width: 768, height: 1024 });
  assert.deepEqual(convertedDimensions(800, 600, 2560), { width: 800, height: 600 });
  assert.deepEqual(convertedDimensions(800, 600, 'original'), { width: 800, height: 600 });
});

test('full size keeps a 108 MP photo under the cap, at its shape', () => {
  const { width, height } = convertedDimensions(12000, 9000, 'original');
  assert.ok(width * height <= ORIGINAL_SIZE_MAX_PIXELS);
  assert.ok(Math.abs(width / height - 12000 / 9000) < 0.001);
});

test('names take the new extension and never collide', () => {
  const taken = new Set<string>();
  assert.equal(convertedName('Holiday.HEIC', 'image/jpeg', taken), 'Holiday.jpg');
  assert.equal(convertedName('holiday.png', 'image/jpeg', taken), 'holiday (2).jpg');
  assert.equal(convertedName('scan', 'image/webp', taken), 'scan.webp');
  assert.equal(convertedName('.png', 'image/png', taken), 'image.png');
});

test('a "compressed" copy that came out larger is not kept', () => {
  const input = { type: 'image/jpeg', size: 1000, width: 10, height: 10 };
  assert.ok(keepsOriginal(input, { ...input, size: 1200 }));
  assert.ok(!keepsOriginal(input, { ...input, size: 800 }));
  assert.ok(!keepsOriginal(input, { ...input, size: 1200, type: 'image/png' }));
  assert.ok(!keepsOriginal(input, { ...input, size: 1200, width: 5, height: 5 }));
});

test('only the offered sizes are sizes', () => {
  assert.ok(isImageSize('original'));
  assert.ok(isImageSize(1600));
  assert.ok(!isImageSize(1700));
});
