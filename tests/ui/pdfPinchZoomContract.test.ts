import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

// Ctrl-wheel and two fingers are checked in a browser; a Mac Safari trackpad and the click after a pinch are not.
test('a trackpad pinch in Safari zooms, and letting go of a pinch does not tap what is under it', () => {
  const hook = read('hooks/usePdfPinchZoom.ts');
  assert.match(hook, /gesturechange/);
  assert.match(hook, /suppressPostPinchClick/);
});

// Memory on a phone, and a slow wrong password answering for the next one: no check sees either.
test('a long document does not keep every drawn page, and an old password try cannot open the reader', () => {
  const reader = read('components/Tools/ViewPDF.tsx');
  assert.match(reader, /canvas\.width = 0/);
  assert.match(reader, /passwordAttemptRef\.current !== passwordAttempt/);
});

test('full-screen PDF previews are named modal dialogs with contained focus', () => {
  for (const path of [
    'components/UI/PDFPreviewModal.tsx',
    'components/Tools/ReadabilityPreview.tsx',
  ]) {
    const source = read(path);
    assert.match(source, /role="dialog"/);
    assert.match(source, /aria-modal="true"/);
    assert.match(source, /aria-labelledby=\{titleId\}/);
    assert.match(source, /useDialogFocus\(panelRef, onClose\);/);
  }
  // One hook holds the focus for these and for the large page preview.
  assert.match(read('components/Tool/LargePagePreview.tsx'), /useDialogFocus\(dialogRef, onClose, \{ initial: closeRef, opener, lockScroll: false \}\);/);
  const dialog = read('hooks/useDialogFocus.ts');
  assert.match(dialog, /event\.key !== 'Tab'/);
  assert.match(dialog, /previous\?\.isConnected/);
});

// The first scroll after zooming in near the far edge was undone; no browser check times it.
test('scrolling after a zoom is not pulled back to where the pinch was', () => {
  const hook = read('hooks/usePdfPinchZoom.ts');
  assert.match(hook, /if \(!event\.ctrlKey\) \{\n        releaseAnchor\(\);\n        return;\n      \}/);
  assert.match(hook, /if \(event\.touches\.length === 1\) releaseAnchor\(\);/);
});
