import assert from 'node:assert/strict';
import test from 'node:test';
import { initialFill, nextFill, originalFill } from '../../services/pdfStreamStyle.ts';

const black = nextFill(initialFill, 'k', ['0', '0', '0', '1'], true);
const red = nextFill(initialFill, 'k', ['0', '1', '1', '0'], true);
const navy = nextFill(initialFill, 'k', ['1', '0.8', '0', '0.3'], true);
const spot = nextFill(nextFill(initialFill, 'cs', ['/CS0'], true), 'scn', ['1'], true);
for (const [fill, sample] of [[black, '#2c2e35'], [navy, '#063579']] as const) {
  for (const other of [red, spot]) {
    test(`keep original CMYK ${sample} next to ${other.space}`, () => {
      const runs = [{ text: 'Total due ', fill }, { text: 'URGENT', fill: other }];
      assert.equal(originalFill(runs, 'Total due ', sample), fill);
    });
  }
}
test('separate runs with the same spot ink are one match', () => {
  const runs = [{ text: 'due', fill: spot }, { text: 'now', fill: black }, { text: 'due', fill: { ...spot } }];
  assert.equal(originalFill(runs, 'due', '#ff0000'), spot);
});
test('a shared paragraph sample cannot override the opacity of an unchanged row', () => {
  const runs = [0.3, 0.6].map((opacity, i) => ({ text: 'Row ' + i, fill: { ...initialFill, opacity } }));
  assert.equal(originalFill(runs, 'Row 0', '#666666'), runs[0].fill);
});

test('a pixel estimate cannot change the tint of an unchanged row', () => {
  const half = { ...spot, values: [0.5] };
  const rows = [{ text: 'Header', fill: spot, sample: '#0000ff' }, { text: 'Other row', fill: half, sample: '#8080ff' }];
  assert.equal(originalFill(rows, 'Other row', '#0000ff', true), half);
  assert.equal(originalFill(rows, 'Header', '#8080ff', false), half);
});

test('selecting a device colour space resets the previous red to black', () => {
  assert.deepEqual(nextFill(red, 'cs', ['/DeviceGray'], true).values, [0]);
  assert.deepEqual(nextFill(red, 'cs', ['/DeviceRGB'], true).values, [0, 0, 0]);
  assert.deepEqual(nextFill(red, 'cs', ['/DeviceCMYK'], true).values, [0, 0, 0, 1]);
});
