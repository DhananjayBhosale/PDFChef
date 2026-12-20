import assert from 'node:assert/strict';
import test from 'node:test';
import { findFormFieldShapes, joinSuggestions, overlapsExistingField } from '../../services/fillableForms.ts';

// A white page picture, 600 x 800 pixels, RGBA, with black shapes drawn on it.
const WIDTH = 600;
const HEIGHT = 800;
const page = () => new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(255);
const fill = (pixels: Uint8ClampedArray, left: number, top: number, right: number, bottom: number, grey = 0) => {
  for (let y = top; y <= bottom; y += 1) {
    for (let x = left; x <= right; x += 1) {
      const index = (y * WIDTH + x) * 4;
      pixels[index] = grey; pixels[index + 1] = grey; pixels[index + 2] = grey; pixels[index + 3] = 255;
    }
  }
};
/** A 1-pixel outline; `top` and `bottom` are the rows the top and bottom borders sit on. */
const outline = (pixels: Uint8ClampedArray, left: number, top: number, right: number, bottom: number) => {
  fill(pixels, left, top, right, top);
  fill(pixels, left, bottom, right, bottom);
  fill(pixels, left, top, left, bottom);
  fill(pixels, right, top, right, bottom);
};
const near = (actual: number, expected: number, label: string) =>
  assert.ok(Math.abs(actual - expected) <= 2 / WIDTH, `${label}: ${actual} is not near ${expected}`);

test('a thin box is found whether its borders sit on odd or even rows', () => {
  for (const [top, bottom] of [[101, 150], [200, 251], [301, 349]]) {
    const pixels = page();
    outline(pixels, 100, top, 399, bottom);
    const found = findFormFieldShapes(pixels, WIDTH, HEIGHT);
    assert.equal(found.length, 1, `rows ${top} and ${bottom}: ${JSON.stringify(found)}`);
    const [box] = found;
    assert.equal(box.kind, 'text');
    near(box.x, 100 / WIDTH, 'left');
    assert.ok(Math.abs(box.y - top / HEIGHT) <= 2 / HEIGHT, `top: ${box.y}`);
    near(box.width, 300 / WIDTH, 'width');
    assert.ok(Math.abs(box.height - (bottom - top) / HEIGHT) <= 2 / HEIGHT, `height: ${box.height}`);
  }
});

test('the top edge of a box is not taken for a writing line, even when the bottom edge is lost', () => {
  // The iOS case (fix round 2 Dec 2026, item 8): the bottom border was missed and the top border
  // became a "writing line", which put a box above it, on the heading.
  for (const top of [100, 101]) {
    const pixels = page();
    fill(pixels, 100, top, 399, top);
    fill(pixels, 100, top, 100, 140);
    fill(pixels, 399, top, 399, 140);
    assert.deepEqual(findFormFieldShapes(pixels, WIDTH, HEIGHT), [], `top row ${top}`);
  }
});

test('a small square is a checkbox, down to about 10 points on a Letter page', () => {
  for (const side of [20, 12]) {
    const pixels = page();
    outline(pixels, 100, 301, 100 + side - 1, 301 + side - 1);
    const found = findFormFieldShapes(pixels, WIDTH, HEIGHT);
    assert.equal(found.length, 1, `side ${side}`);
    assert.equal(found[0].kind, 'checkbox');
  }
});

test('an empty writing line gets a text field just above it', () => {
  const pixels = page();
  fill(pixels, 100, 500, 349, 501);
  const found = findFormFieldShapes(pixels, WIDTH, HEIGHT);
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.equal(found[0].kind, 'text');
  near(found[0].x, 100 / WIDTH, 'left');
  near(found[0].width, 250 / WIDTH, 'width');
  assert.ok(found[0].y + found[0].height <= 501 / HEIGHT + 1e-9, 'the field ends at the line');
  assert.ok(found[0].y < 500 / HEIGHT, 'the field is above the line');
});

test('a line with a heading right above it is not a writing line', () => {
  const pixels = page();
  // "Letters": 8 x 14 pixel strokes, 4 pixels apart, 6 pixels above the line.
  for (let x = 100; x < 300; x += 12) fill(pixels, x, 605, x + 7, 618);
  fill(pixels, 100, 625, 349, 626);
  assert.deepEqual(findFormFieldShapes(pixels, WIDTH, HEIGHT), []);
});

test('nothing is suggested on a field the PDF already has', () => {
  const pixels = page();
  outline(pixels, 100, 101, 399, 150);
  outline(pixels, 100, 301, 119, 320);
  const existing = [{ x: 100 / WIDTH, y: 101 / HEIGHT, width: 300 / WIDTH, height: 50 / HEIGHT }];
  const found = findFormFieldShapes(pixels, WIDTH, HEIGHT, { fields: existing });
  assert.equal(found.length, 1);
  assert.equal(found[0].kind, 'checkbox');
  assert.equal(overlapsExistingField({ x: 0.1, y: 0.5, width: 0.2, height: 0.05 }, existing), false);
  assert.equal(overlapsExistingField({ x: 0.2, y: 0.12, width: 0.4, height: 0.05 }, existing), true);
});

test('a grey border, as a soft drawing makes it, is still found', () => {
  const pixels = page();
  fill(pixels, 100, 101, 399, 101, 100);
  fill(pixels, 100, 150, 399, 150, 100);
  fill(pixels, 100, 101, 100, 150, 100);
  fill(pixels, 399, 101, 399, 150, 100);
  assert.equal(findFormFieldShapes(pixels, WIDTH, HEIGHT).length, 1);
});

test('a shape just under or right of a label takes its name, and no label adds a box of its own', () => {
  const signature = { name: 'signature', label: { x: 0.08, y: 0.26, width: 0.08, height: 0.014 }, box: { x: 0.18, y: 0.257, width: 0.42, height: 0.032 } };
  const nameLabel = { name: 'name', label: { x: 0.08, y: 0.19, width: 0.05, height: 0.014 }, box: { x: 0.15, y: 0.187, width: 0.42, height: 0.032 } };
  const city = { name: 'city', label: { x: 0.08, y: 0.6, width: 0.04, height: 0.014 }, box: { x: 0.14, y: 0.597, width: 0.42, height: 0.032 } };
  const shapes = [
    { x: 0.147, y: 0.167, width: 0.39, height: 0.035, kind: 'text' as const }, // the line right of "Name:"
    { x: 0.082, y: 0.293, width: 0.41, height: 0.035, kind: 'text' as const }, // the line under "Signature"
    { x: 0.082, y: 0.369, width: 0.016, height: 0.013, kind: 'checkbox' as const }, // no label
  ];
  const joined = joinSuggestions([signature, nameLabel, city], shapes);
  assert.deepEqual(joined.map((item) => [item.name ?? item.kind, item.y]), [
    ['name', 0.167],
    ['signature', 0.293],
    ['checkbox', 0.369],
    // "City:" has no shape near it: no guessed box beside it (Dec 2026 detection research).
  ]);
});

test('a letter\'s bowl is not a checkbox: a curved side, a thick stroke, ink inside, or a line of text', () => {
  // "D": straight spine, curved right side.
  let pixels = page();
  fill(pixels, 100, 300, 115, 301);
  fill(pixels, 100, 318, 115, 319);
  fill(pixels, 100, 300, 101, 319);
  for (let y = 300; y <= 319; y += 1) {
    const bulge = Math.round(5 * Math.sin(Math.PI * (y - 300) / 19));
    fill(pixels, 114 + bulge, y, 115 + bulge, y);
  }
  assert.deepEqual(findFormFieldShapes(pixels, WIDTH, HEIGHT), [], 'curved side');
  // A square drawn with a thick, bold stroke.
  pixels = page();
  for (let inset = 0; inset < 6; inset += 1) outline(pixels, 100 + inset, 300 + inset, 119 - inset, 319 - inset);
  assert.deepEqual(findFormFieldShapes(pixels, WIDTH, HEIGHT), [], 'thick stroke');
  // A square with ink inside ("B", "8", a filled mark).
  pixels = page();
  outline(pixels, 100, 300, 119, 319);
  fill(pixels, 104, 304, 115, 315);
  assert.deepEqual(findFormFieldShapes(pixels, WIDTH, HEIGHT), [], 'ink inside');
  // A clean square inside a line of text.
  pixels = page();
  outline(pixels, 100, 300, 119, 319);
  const text = [{ x: 90 / WIDTH, y: 296 / HEIGHT, width: 200 / WIDTH, height: 28 / HEIGHT }];
  assert.deepEqual(findFormFieldShapes(pixels, WIDTH, HEIGHT, { text }), [], 'inside text');
  assert.equal(findFormFieldShapes(pixels, WIDTH, HEIGHT).length, 1, 'the same square alone is a checkbox');
});

test('a label close above a writing line leaves a shorter field under the label, not none', () => {
  // "Full name" about 20 pt over its line (Fable review, 2 Dec 2026): the field fills the clear space.
  const pixels = page();
  fill(pixels, 100, 470, 160, 480);
  fill(pixels, 100, 500, 349, 501);
  const found = findFormFieldShapes(pixels, WIDTH, HEIGHT);
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.equal(found[0].kind, 'text');
  assert.ok(found[0].y * HEIGHT > 480, `the field starts below the label: ${found[0].y * HEIGHT}`);
  assert.ok((found[0].y + found[0].height) * HEIGHT <= 501, 'the field ends at the line');

  const tight = page();
  fill(tight, 100, 486, 160, 494);
  fill(tight, 100, 500, 349, 501);
  assert.deepEqual(findFormFieldShapes(tight, WIDTH, HEIGHT), [], 'no room to write under a label 5 pt above the line');
});

test('a writing line with its label on the same row ("Name: ____") gets a field', () => {
  const pixels = page();
  fill(pixels, 40, 488, 90, 499);
  fill(pixels, 100, 500, 349, 500);
  const found = findFormFieldShapes(pixels, WIDTH, HEIGHT);
  assert.equal(found.length, 1, JSON.stringify(found));
  near(found[0].x, 100 / WIDTH, 'left');
});

test('two boxes that share a border are still found', () => {
  // Their divider sits on the middle column of the shared top border (Fable review, 2 Dec 2026).
  const pixels = page();
  outline(pixels, 100, 300, 149, 349);
  outline(pixels, 149, 300, 198, 349);
  assert.ok(findFormFieldShapes(pixels, WIDTH, HEIGHT).length >= 1);
});

// Review C-13: every radio button went into one group, "choice", so a form could hold one radio question.
test('Make fillable writes one radio group per group name', async () => {
  const { PDFDocument } = await import('pdf-lib');
  const { createFillablePdf } = await import('../../services/fillableForms.ts');
  const scope = globalThis as { FileReader?: unknown };
  const previous = scope.FileReader;
  scope.FileReader = class {
    result: ArrayBuffer | null = null;
    onload: (() => void) | null = null;
    onerror: ((error: unknown) => void) | null = null;
    readAsArrayBuffer(blob: Blob) { blob.arrayBuffer().then((buffer) => { this.result = buffer; this.onload?.(); }, (error) => this.onerror?.(error)); }
  };
  try {
    const source = await PDFDocument.create();
    source.addPage([600, 800]);
    const file = new File([await source.save()], 'form.pdf', { type: 'application/pdf' });
    const radio = (name: string, radioGroup: string, y: number) => ({ id: name, name, kind: 'radio' as const, pageIndex: 0, x: 0.1, y, width: 0.04, height: 0.03, required: false, radioGroup });
    const bytes = await createFillablePdf(file, [radio('yes', 'smoker', 0.1), radio('no', 'smoker', 0.2), radio('male', 'sex', 0.4), radio('female', 'sex', 0.5)]);
    const saved = await PDFDocument.load(bytes);
    const groups = saved.getForm().getFields().filter((field) => field.constructor.name === 'PDFRadioGroup')
      .map((field) => [field.getName(), (field as unknown as { getOptions(): string[] }).getOptions()]);
    assert.deepEqual(groups.map(([name]) => name).sort(), ['sex', 'smoker']);
    assert.deepEqual(Object.fromEntries(groups), { smoker: ['yes', 'no'], sex: ['male', 'female'] });
  } finally {
    scope.FileReader = previous;
  }
  const screen = (await import('node:fs')).readFileSync(new URL('../../components/Tools/MakeFillable.tsx', import.meta.url), 'utf8');
  assert.match(screen, /radioGroup: kind === 'radio' \? radioGroup\.trim\(\) \|\| DEFAULT_RADIO_GROUP : undefined/);
  assert.match(screen, /if \(count < 2\) messages\.push\(t\('make-fillable\.radioGroupNeedsTwo'/);
});
