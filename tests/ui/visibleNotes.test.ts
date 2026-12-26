import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Notes that prevent a mistake or promise privacy are visible.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

// Nothing else reads these two notes on the screen.
test('the password rule and the note about saved details can be seen, not only heard', () => {
  assert.match(read('components/Tools/SecurityPDF.tsx'), /<span id="protect-password-help" className="tk-hintfield-hint"[^>]*>\{t\("security-pdf\.at\.least\.4\.characters\.with\.spaces\.preserved\.e0bf40"\)\}<\/span>/);
  assert.doesNotMatch(read('components/Tools/BusinessDocumentBuilder.tsx'), /<p id=\{yourDetailsHintId\} className="sr-only"/);
});
