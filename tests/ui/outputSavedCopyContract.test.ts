import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { downloadSaveName } from '../../components/UI/format.ts';

const source = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

// The screens' own wiring: the result sheet is too large to mount in Node.
test('renaming a saved result renames the file in Downloads, and closing an unsaved one asks first', () => {
  const output = source('components/UI/OutputCenter.tsx');
  assert.match(output, /platform\.renameSaved\(saved\.exportRef, requested\)/);
  assert.match(output, /if \(unsaved\) discardPrompt\.ask\(dismiss\)/);
});

// No browser check can raise the iOS keyboard over a sheet.
test('the rename field is not hidden behind the iOS keyboard', () => {
  const primitives = source('components/UI/Primitives.tsx');
  assert.match(primitives, /paddingBottom: 'var\(--chef-keyboard-inset, 0px\)'/);
  assert.match(primitives, /max-h-\[calc\(100dvh-env\(safe-area-inset-top\)-var\(--chef-keyboard-inset,0px\)-var\(--chef-viewport-offset-top,0px\)\)\]/);
  assert.match(primitives, /sm:max-h-\[calc\(100dvh-2rem-var\(--chef-keyboard-inset,0px\)-var\(--chef-viewport-offset-top,0px\)\)\]/);
});

// NAV-17, NAV-19 and Android 2.5.0: saving a result again asked for "split (2).zip" and got "split (2) (1).zip".
test('a repeat download asks for the result\'s own name, not the suffixed copy\'s', () => {
  assert.equal(downloadSaveName('split.zip', '.zip', 'split (2).zip', null), 'split.zip');
  // A name typed in the sheet before the first save wins ("save and then rename").
  assert.equal(downloadSaveName('split.zip', '.zip', 'split (2).zip', 'x.zip'), 'x.zip');
  assert.equal(downloadSaveName('split', '.zip', 'split (2).zip', null), 'split.zip');
  assert.equal(downloadSaveName(undefined, '.zip', 'split (2).zip', null), 'split (2).zip');
});

// iOS review I12-09: a text result asked to discard the files and then opened Tools without the file.
test('a text result does not offer "Use in another tool", which would lose it', () => {
  assert.match(source('components/UI/OutputCenter.tsx'), /\{\(isPdf \|\| isArchive\) && \(/);
});
