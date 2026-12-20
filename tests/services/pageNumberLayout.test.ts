import assert from 'node:assert/strict';
import test from 'node:test';
import { PAGE_NUMBER_BASELINE_BELOW_CENTRE, pageNumberLayout } from '../../services/androidParity.ts';

// Digits rise about 0.72 of the font size above the baseline in Helvetica.
const DIGIT_HEIGHT = 0.72;
const layoutAt = (yPercent: number, fontSize = 10) => pageNumberLayout({
  pageWidth: 595, pageHeight: 842, text: 'Page 1', fontSize,
  placement: { xPercent: 0.5, yPercent },
  measureTextWidth: (text, size) => text.length * size * 0.5,
})!;

// Review C-31: at the top limit the baseline was the page's top edge, so the number was drawn above the page.
test('a page number at 0% and 100% stays on the page, centred on its setting', () => {
  for (const fontSize of [8, 10, 24]) {
    const top = layoutAt(1, fontSize);
    assert.ok(top.baselineY + DIGIT_HEIGHT * fontSize <= 842, `top at ${fontSize} pt`);
    assert.ok(top.baselineY > 842 - 1.5 * fontSize, 'and still at the top');
    const bottom = layoutAt(0, fontSize);
    assert.ok(bottom.baselineY >= 0, `bottom at ${fontSize} pt`);
    assert.ok(bottom.baselineY < fontSize, 'and still at the bottom');
  }
  const middle = layoutAt(0.5);
  assert.equal(middle.centerY, 421);
  assert.equal(middle.baselineY, 421 - PAGE_NUMBER_BASELINE_BELOW_CENTRE * 10);
});
