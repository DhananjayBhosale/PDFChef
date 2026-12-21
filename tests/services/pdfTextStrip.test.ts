import assert from 'node:assert/strict';
import test from 'node:test';
import { withoutShownText } from '../../services/pdfTextStrip.ts';
import { contentOperators } from '../../services/pdfTextOperators.ts';

// Review, 10 Nov 2026: PDF to Word turned "a formatted colored graphics pdf into black and white
// text-only word document". The page picture behind the Word text is the page without its words.
test('text-showing operators go and every drawing, colour and picture stays', () => {
  const content = [
    'q 0.13 0.24 0.55 rg 0 772 595 70 re f Q',
    'BT /F1 18 Tf 1 1 1 rg 85 812 Td (Electronic Reservation Slip) Tj ET',
    'BT /F2 10 Tf 40 600 Td [(PNR) -250 (4521)] TJ 0 -12 Td (next) \' 1 2 (spaced) " ET',
    '0.4 0.45 0.55 RG 40 662 m 555 662 l S',
    'q 120 0 0 120 435 430 cm /Im1 Do Q',
  ].join('\n');
  const stripped = withoutShownText(content)!;
  const operators = contentOperators(stripped).map((op) => op.op);
  for (const shown of ['Tj', 'TJ', "'", '"']) assert.ok(!operators.includes(shown), `${shown} is removed`);
  for (const kept of ['re', 'f', 'rg', 'RG', 'm', 'l', 'S', 'Do', 'cm', 'BT', 'ET', 'Td', 'Tf']) assert.ok(operators.includes(kept), `${kept} stays`);
  assert.ok(!/Electronic|PNR|spaced|next/.test(stripped));
  // A quote operator still moves to the next line, so later text-positioning stays as it was.
  assert.ok(operators.filter((op) => op === 'T*').length >= 2);
});

test('a stream that cannot be read is reported instead of half-stripped', () => {
  assert.equal(withoutShownText('BT (unterminated Tj ET'), null);
});
