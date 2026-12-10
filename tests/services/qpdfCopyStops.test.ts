import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { runQpdfOnCopy } from '../../services/qpdfRetry.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
// What qpdf-run rejects with when qpdf's WebAssembly build meets a stream with no /Length: the
// C++ exception reaches the worker as a bare number (fuzz corpus, Dec 2026).
const qpdfStop = () => Object.assign(new Error('423920'), { name: 'QpdfRunError', code: 'QPDF_EXEC_FAILED' });
const unreadable = new Error('This PDF could not be read.');

// Fuzz corpus, Dec 2026: an unencrypted PDF whose attached file lost its /Length key. qpdf stopped on
// it, then on pdf-lib's copy too, because pdf-lib writes an object it could not parse back as the
// bytes it read. Unlock PDF said "Unable to unlock PDF. Check password and try again" and Protect
// PDF "If it already has a password, unlock it first", for a file with no password at all.
test('pdf-lib keeps the damage that stopped qpdf, so its copy is no cure', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  await doc.attach(new TextEncoder().encode('notes'), 'notes.txt', { mimeType: 'text/plain' });
  const text = Buffer.from(await doc.save({ useObjectStreams: false })).toString('latin1');
  const damaged = text.replace(/(\/Type \/EmbeddedFile[^]*?)\/Length/, '$1\xa3Length');
  assert.notEqual(damaged, text);
  const copy = await (await PDFDocument.load(Buffer.from(damaged, 'latin1'), { updateMetadata: false })).save({ useObjectStreams: false });
  assert.match(Buffer.from(copy).toString('latin1'), /\xa3Length/);
});

test('qpdf stopping on the copy as well names the file as unreadable, not the password', async () => {
  await assert.rejects(runQpdfOnCopy(() => Promise.reject(qpdfStop()), new Uint8Array(), () => unreadable), (error) => error === unreadable);
  // Anything else is still the tool's own failure, and a copy qpdf can read is used.
  const timeout = Object.assign(new Error('QPDF worker timed out.'), { name: 'QpdfRunError', code: 'QPDF_TIMEOUT' });
  await assert.rejects(runQpdfOnCopy(() => Promise.reject(timeout), new Uint8Array(), () => unreadable), (error) => error === timeout);
  const out = new Uint8Array([1]);
  assert.equal(await runQpdfOnCopy(async () => out, new Uint8Array(), () => unreadable), out);
  assert.match(read('services/pdfDocument.ts'), /return runQpdfOnCopy\(run, copy, \(\) => unreadablePdfError\(error\)\);/);
});
