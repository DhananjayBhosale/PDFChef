import assert from 'node:assert/strict';
import test from 'node:test';
import { redrawInk } from '../../services/pdfRedrawInk.ts';

// Round 04 #5 (cc-amex): letters crossing a grey watermark band were sampled pale and redrawn
// nearly white. Sampled colours now take the removed text's own fill when it had only one.
test('a redrawn letter takes the removed text\'s single fill colour, never a sampled pale one', async () => {
  assert.equal(redrawInk('#d9d9d9', ['#000000'], true), '#000000', 'a pale sample over a watermark');
  assert.equal(redrawInk('#101010', ['#000000', '#c00000'], true), '#000000', 'two inks: the nearest');
  assert.equal(redrawInk('#d9d9d9', ['#000000', '#c00000'], true), '#d9d9d9', 'two inks and far from both: kept');
  assert.equal(redrawInk('#ff0000', ['#000000'], false), '#ff0000', 'a colour the reader chose is kept');
  assert.equal(redrawInk('#333333', undefined, true), '#333333');
});
