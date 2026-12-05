import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { textZoomOf } from '../../services/textZoom.ts';

// Android 2.5.0 review (3 Dec 2026): Android draws text at its own font size without telling the
// page, so the large-text layouts made for iOS Dynamic Type never applied there.
test('the probe height gives the text zoom, and a broken reading counts as normal text', () => {
  assert.equal(textZoomOf(100), 1);
  assert.equal(textZoomOf(200), 2);
  assert.equal(textZoomOf(115), 1.15);
  assert.equal(textZoomOf(0), 1);
  assert.equal(textZoomOf(Number.NaN), 1);
});

test('outside the iPhone app the phone\'s own large text sets the large-text flag', () => {
  const hook = readFileSync(new URL('../../hooks/useAppearance.tsx', import.meta.url), 'utf8');
  assert.match(hook, /Capacitor\.getPlatform\(\) === 'ios' \? followDynamicType\(\) : followTextZoom\(\)/);
  const css = readFileSync(new URL('../../components/Tool/tool.css', import.meta.url), 'utf8');
  // At large text the foot sheet keeps its 80% cap, as at the app's own Large and Largest.
  assert.match(css, /:not\(\[data-text-scale="larger"\]\):not\(\[data-system-text-scale="large"\]\) \.tk-tool:not\(\[data-wide\]\) > \.tk-sheet:not/);
});

// Android 2.5.0 retest (3 Dec 2026, 08:30): rem stays 16 px under Android's text zoom, so the 16rem
// container rule never stacked Page Numbers' "Horizontal" slider. The zoom mark does it instead.
test('under Android\'s text zoom a one-row slider takes its own line and the number box widens', () => {
  const zoom = readFileSync(new URL('../../services/textZoom.ts', import.meta.url), 'utf8');
  assert.match(zoom, /root\.dataset\.systemTextZoom = 'large'/);
  assert.match(zoom, /root\.style\.setProperty\('--system-text-zoom', String\(zoom\)\)/);
  const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
  assert.match(css, /:root\[data-system-text-zoom\] \.tk-pop \.tk-sliders \.chef-slider-row:not\(\[data-titled\]\) > \.chef-slider \{ grid-column: 1 \/ -1; grid-row: 2; \}/);
  assert.match(css, /:root\[data-system-text-zoom\] \.tk-pop \.tk-sliders \.chef-slider-value input \{ width: calc\(min\(3\.5rem, 6ch\) \* var\(--system-text-zoom, 1\)\); \}/);
});
