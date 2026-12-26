import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Path to 9, part 1 (owner decisions of 2026-11-14). Behaviour is checked in the browser by
// scripts/verify-path-to-9-part1.mjs; these pin the contracts in the source.
const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

// Picks and Enter are pressed by scripts/verify-path-to-9-part1.mjs; an invalid value is not.
test('Enter on a value that is not valid keeps the card open, so its error stays in sight', () => {
  assert.match(read('components/Tool/Popover.tsx'), /field\.getAttribute\('aria-invalid'\) === 'true' \|\| field\.closest\('\[data-enter-invalid\]'\)/);
});
