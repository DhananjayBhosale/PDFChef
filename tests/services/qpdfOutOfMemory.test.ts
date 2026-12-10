import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import english from '../../services/i18n/en-US.ts';
import { qpdfRanOutOfMemory } from '../../services/qpdfRetry.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
// What qpdf-run's worker rejects with when qpdf's heap is full (a 6,000-page file, fuzz corpus).
const qpdfError = (message: string, code = 'QPDF_EXEC_FAILED') => Object.assign(new Error(message), { name: 'QpdfRunError', code });

/** The WebAssembly memory qpdf runs in: [minimum, maximum] in 64 KiB pages. */
const qpdfMemoryPages = () => {
  const bytes = readFileSync(resolve(root, 'node_modules/qpdf-run/vendor/qpdf/lib/qpdf.wasm'));
  let at = 8;
  const leb = () => { let value = 0; let shift = 0; let byte; do { byte = bytes[at++]; value |= (byte & 127) << shift; shift += 7; } while (byte & 128); return value >>> 0; };
  while (at < bytes.length) {
    const id = bytes[at++];
    const size = leb();
    const end = at + size;
    if (id === 5) { leb(); const flags = bytes[at++]; const min = leb(); return [min, flags & 1 ? leb() : Infinity]; }
    at = end;
  }
  return null;
};

// Fuzz corpus, Dec 2026: Protect PDF on a 6,000-page file said "This PDF could not be protected. If it
// already has a password, unlock it first", and Unlock PDF said "Check password and try again": qpdf
// had run out of memory, and the password had nothing to do with it.
test('qpdf running out of memory is told apart from a password or a damaged file', () => {
  const [min, max] = qpdfMemoryPages()!;
  assert.equal(max, min, 'qpdf cannot grow its memory');
  assert.ok(min * 65536 <= 64 * 1024 * 1024, 'and it is small');
  for (const message of ['Aborted(OOM). Build with -sASSERTIONS for more info.', 'Aborted(Cannot enlarge memory arrays to size 2147483648 bytes)', 'std::bad_alloc: allocation failed']) {
    assert.equal(qpdfRanOutOfMemory(qpdfError(message)), true, message);
  }
  for (const other of [qpdfError('qpdf exited with status 2'), qpdfError('Aborted(OOM)', 'QPDF_TIMEOUT'), new Error('Aborted(OOM)'), null, 'OOM']) {
    assert.equal(qpdfRanOutOfMemory(other), false, String(other));
  }
});

test('Protect and Unlock name a PDF too large for qpdf instead of blaming the password', () => {
  assert.match(english['error.pdfTooLargeForQpdf'], /too large/);
  assert.doesNotMatch(english['error.pdfTooLargeForQpdf'], /password/i);
  const runner = read('services/qpdfBrowser.ts');
  assert.match(runner, /qpdfRanOutOfMemory\(error\)\)[\s\S]{0,120}new LocalizedError\('error\.pdfTooLargeForQpdf'\)/);
  const unlock = read('services/pdfDocument.ts').split('export const unlockPDF')[1].split('export interface EditorElement')[0];
  assert.match(unlock, /translationKey === 'error\.pdfTooLargeForQpdf'\) throw error/);
  assert.match(read('components/Tools/UnlockPDF.tsx'), /pdfFailureMessage\(error, t\("android-parity\.unable\.to\.unlock\.pdf\.check\.password\.and\.5aefc8"\)\)/);
  assert.match(read('components/Tools/SecurityPDF.tsx'), /problem \?\? pdfFailureMessage\(error, t\("security-pdf\.this\.pdf\.could\.not\.be\.protected\.if\.2430e7"\)\)/);
});
