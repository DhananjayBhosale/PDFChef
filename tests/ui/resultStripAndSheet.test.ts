import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The result strip and the result sheet.
// Pass 5 fixes (output/web/pass5-fixes/REPORT.md): the review's usability items.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

test('a result line gives its size only, and the sheet starts on its main action (H3-02, desktop-08)', () => {
  const output = read('components/UI/OutputCenter.tsx');
  assert.doesNotMatch(output, /available\.until\.dismissed/);
  assert.doesNotMatch(read('services/i18n/en-US.ts'), /available until dismissed/);
  assert.match(output, /<div data-sheet-primary-focus="">\{primaryAction\}<\/div>/);
});
