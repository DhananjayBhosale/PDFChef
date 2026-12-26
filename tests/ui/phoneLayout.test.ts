import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// The phone layout (owner decisions of 2026-11-15). Behaviour is checked in the browser by
// tests/browser/phoneLayoutChecks.mjs; these pin the contracts in the source.
const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

// Once there is a result, the foot sheet hides the outcome line; it must not hide a problem.
test('errors and cautions stay on a phone screen once a result exists', () => {
  assert.match(read('components/Tool/tool.css'), /\.tk-sheet:has\(> \.tk-result > \*\) > \.tk-notice:not\(:has\(\[data-tone="error"\], \[data-tone="pending"\], \[data-tone="caution"\], \[role="alert"\], \[data-live\]\)\) \{ display: none; \}/);
});

// The browser checks cannot type with an input method.
test('the Enter that finishes a Japanese, Chinese or Hindi word does not close the card', () => {
  assert.match(read('components/Tool/Popover.tsx'), /event\.nativeEvent\.isComposing \|\| composing\.current\) return;/);
});
