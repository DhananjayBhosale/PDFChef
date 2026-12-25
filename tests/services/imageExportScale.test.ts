import assert from 'node:assert/strict';
import test from 'node:test';
import { imageExportRenderScale } from '../../services/androidParity.ts';

// The app's medium profile: the longest side aims for 1600, between 0.75x and 1.35x.
test('image export scale: the page is aimed at 1600 on its longest side, then the chosen scale applies', () => {
  const sides = [0, 1, 72, 200, 595, 612, 792, 842, 1000, 1185, 1186, 1600, 2000, 2133, 2134, 2400, 5000, 14400, 595.276, 841.89];
  for (const width of sides) {
    for (const height of sides) {
      for (const requested of [-1, 0, 0.75, 1, 1.2, 2, 3, 9, Number.NaN]) {
        const chosen = Number.isFinite(requested) ? Math.min(3, Math.max(0.75, requested)) : 1.2;
        const adaptive = Math.min(1.35, Math.max(0.75, 1600 / Math.max(1, width, height)));
        const expected = Math.min(4, Math.max(0.75, adaptive * chosen));
        assert.equal(imageExportRenderScale(width, height, requested), expected, `${width}x${height} @ ${requested}`);
      }
    }
  }
});
