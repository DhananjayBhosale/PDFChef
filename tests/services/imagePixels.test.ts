import assert from 'node:assert/strict';
import test from 'node:test';
import { applyPhotoFilter, clearSignaturePaper, fitInside, inkBounds, otsuThreshold } from '../../services/imagePixels.ts';

/** A photo of paper: lit from the left (245) to a shadow on the right (150), with grain. */
const paperPhoto = (width: number, height: number, ink: (x: number, y: number) => [number, number, number] | null) => {
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = 7;
  const noise = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed / 0x7fffffff - 0.5) * 8; };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      const light = 245 - (95 * x) / width + noise();
      const stroke = ink(x, y);
      const [r, g, b] = stroke ? stroke.map((channel) => channel * (light / 255)) : [light, light * 0.98, light * 0.94];
      data[at] = r; data[at + 1] = g; data[at + 2] = b; data[at + 3] = 255;
    }
  }
  return data;
};

const inStroke = (x: number, y: number) => Math.abs(y - (40 + Math.sin(x / 9) * 14)) < 2.5 && x > 30 && x < 270;

test('a photographed signature loses its paper, even in shade, and keeps its blue ink', () => {
  const width = 300;
  const height = 100;
  const data = paperPhoto(width, height, (x, y) => (inStroke(x, y) ? [30, 60, 170] : null));
  clearSignaturePaper(data, width, height);
  let paperLeft = 0;
  let paperTotal = 0;
  let inkKept = 0;
  let inkTotal = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      if (inStroke(x, y) && Math.abs(y - (40 + Math.sin(x / 9) * 14)) < 1.5) {
        inkTotal += 1;
        if (data[at + 3] > 200 && data[at + 2] > data[at] + 40) inkKept += 1;
      } else if (!inStroke(x, y) && Math.abs(y - (40 + Math.sin(x / 9) * 14)) > 5) {
        paperTotal += 1;
        if (data[at + 3] > 10) paperLeft += 1;
      }
    }
  }
  assert.ok(paperLeft / paperTotal < 0.005, `paper left behind: ${paperLeft} of ${paperTotal}`);
  assert.ok(inkKept / inkTotal > 0.95, `ink kept blue and solid: ${inkKept} of ${inkTotal}`);
});

test('Darken ink makes a pale stroke dark without changing its hue', () => {
  const width = 200;
  const height = 80;
  const data = paperPhoto(width, height, (x, y) => (inStroke(x, y) ? [110, 130, 210] : null));
  clearSignaturePaper(data, width, height, { darken: true });
  for (let at = 0; at < data.length; at += 4) {
    if (data[at + 3] < 250) continue;
    assert.ok(Math.max(data[at], data[at + 1], data[at + 2]) <= 91, 'darkened');
    assert.ok(data[at + 2] >= data[at], 'still blue');
  }
});

test('the ink box ignores a stray speck and keeps room around the strokes', () => {
  const width = 100;
  const height = 60;
  const data = new Uint8ClampedArray(width * height * 4);
  const ink = (x: number, y: number) => { data[(y * width + x) * 4 + 3] = 255; };
  for (let x = 20; x <= 70; x += 1) for (let y = 25; y <= 35; y += 1) ink(x, y);
  ink(98, 2);
  assert.deepEqual(inkBounds(data, width, height, 24, 2), { x: 18, y: 23, width: 55, height: 15 });
  assert.equal(inkBounds(new Uint8ClampedArray(16), 2, 2), null);
});

test('black and white makes shaded paper white and text black', () => {
  const width = 240;
  const height = 120;
  const text = (x: number, y: number) => y % 20 < 4 && x % 30 < 20;
  const data = paperPhoto(width, height, (x, y) => (text(x, y) ? [20, 20, 20] : null));
  applyPhotoFilter(data, width, height, 'bw');
  let wrong = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const value = data[(y * width + x) * 4];
      if (text(x, y) ? value !== 0 : value !== 255) wrong += 1;
    }
  }
  assert.ok(wrong / (width * height) < 0.02, `${wrong} pixels on the wrong side`);
});

test('the document filter evens out the light: the shaded paper is as white as the lit paper', () => {
  const width = 240;
  const height = 60;
  const data = paperPhoto(width, height, () => null);
  applyPhotoFilter(data, width, height, 'document');
  const left = data[(30 * width + 10) * 4];
  const right = data[(30 * width + 230) * 4];
  assert.ok(left >= 245 && right >= 245, `lit ${left}, shaded ${right}`);
});

test('grayscale leaves equal channels', () => {
  const data = new Uint8ClampedArray([200, 30, 90, 255, 10, 220, 40, 255]);
  applyPhotoFilter(data, 2, 1, 'grayscale');
  assert.equal(data[0], data[1]);
  assert.equal(data[1], data[2]);
  assert.equal(data[4], data[6]);
});

test('fitting never stretches a picture: contain and cover both keep its shape', () => {
  for (const [w, h] of [[6000, 800], [700, 5000], [4000, 3000], [1, 1]]) {
    for (const mode of ['contain', 'cover'] as const) {
      const fit = fitInside(w, h, 595, 842, mode);
      assert.ok(Math.abs(fit.width / fit.height - w / h) < 1e-9, `${w}x${h} ${mode}`);
      if (mode === 'contain') assert.ok(fit.width <= 595.0001 && fit.height <= 842.0001);
      else assert.ok(fit.width >= 594.9999 && fit.height >= 841.9999);
    }
  }
});

test("Otsu's threshold splits two groups between them", () => {
  const histogram = new Array(256).fill(0);
  histogram[40] = 500;
  histogram[220] = 4000;
  const threshold = otsuThreshold(histogram);
  assert.ok(threshold >= 40 && threshold < 220);
});
