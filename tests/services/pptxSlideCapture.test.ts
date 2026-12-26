import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const source = readFileSync(resolve(root, 'services/officeDocument.ts'), 'utf8');
const between = (start: string, end: string) => {
  const from = source.indexOf(start);
  assert.ok(from >= 0, `${start} is missing`);
  const to = source.indexOf(end, from + start.length);
  return source.slice(from, to < 0 ? undefined : to);
};
const slideRoot = between('const slideRoot = ', '\n};');
const drawSlide = between('const drawSlide = async', '\n};');
const conversion = between('export const convertPptxToPdf', '\n};');
const firstSlide = between('export const renderPptxFirstSlide', '\n};');

// CRT-50: a 4:3 slide was scaled with a CSS transform and its right and bottom quarter came out blank.
// The browser parity check draws 16:9 only, where the scale is 1.
test('a 4:3 PowerPoint slide does not lose its right and bottom edge in the PDF', () => {
  for (const part of [slideRoot, drawSlide, conversion, firstSlide]) assert.doesNotMatch(part, /transform:\s*`scale\(/);
  const capture = drawSlide.slice(drawSlide.indexOf('html2canvas(root, {'));
  const options = capture.slice(0, capture.indexOf('});'));
  assert.match(options, /width: presentation\.width,/);
  assert.match(options, /height: presentation\.height,/);
});
