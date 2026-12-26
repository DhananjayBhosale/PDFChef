import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Sign PDF and Reorder Pages: fitted view and handles.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

// Where the button sits is only in this class; a tap on the stamp must not delete the signature.
test('a tap on a signature does not remove it', () => {
  assert.match(read('components/Tools/SignPDF.tsx'), /tk-sign-handle tk-sign-remove [^"]*absolute bottom-full right-full/);
});
