import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setTemporaryLocale, t } from '../../services/i18n/core.ts';
import { LocalizedError, localizeError, nativeDocumentMessage } from '../../services/i18n/errors.ts';

// What Capacitor hands the page when a native plugin calls call.reject(message, code).
const rejection = (message: string, code: string) => Object.assign(new Error(message), { code });

test('a full disk on Android or iOS reads as a translated storage line, not the plugin text', async () => {
  const android = rejection('There is not enough storage.', 'DOCUMENT_STORAGE_FULL');
  assert.equal(localizeError(android), t('native-document.storage-full'));
  try {
    await setTemporaryLocale('hi-IN');
    const shown = localizeError(android);
    assert.equal(shown, t('native-document.storage-full'));
    assert.notEqual(shown, android.message);
    assert.match(shown, /[ऀ-ॿ]/, 'Hindi screen shows Hindi text');
  } finally {
    await setTemporaryLocale('en-US');
  }
});

test('the missing-file code has its own line; every other plugin code gets one plain line', () => {
  assert.equal(localizeError(rejection('The retained document is unavailable.', 'DOCUMENT_NOT_FOUND')),
    t('use-workspace-runtime.that.file.is.no.longer.stored.on.a99d6c'));
  for (const [message, code] of [
    ['The document request is invalid.', 'DOCUMENT_INVALID_ARGUMENT'],
    ['The document is unavailable.', 'DOCUMENT_UNAVAILABLE'],
    ['The document operation could not be completed.', 'DOCUMENT_IO_FAILED'],
    ['Invalid argument.', 'INVALID_ARGUMENT'],
    ['The write session is invalid or expired.', 'INVALID_SESSION'],
    ['Operation failed.', 'PRESENTATION_FAILED'],
    // Android sends this for a share already in progress and for count limits too, so
    // "This file is too large" would be wrong advice.
    ['A share preparation is already active.', 'DOCUMENT_LIMIT_EXCEEDED'],
  ]) {
    assert.equal(localizeError(rejection(message, code)), t('native-document.failed'), code);
  }
});

test('a save that may have worked does not say that it failed', () => {
  const shown = localizeError(rejection('The document may already be saved.', 'DOCUMENT_DURABILITY_UNCERTAIN'));
  assert.equal(shown, 'This file may already be saved. Check your files before you try again.');
  assert.notEqual(shown, t('native-document.failed'));
});

test('errors that are not native document rejections keep their own handling', () => {
  // The scanner has its own table on the Make PDF screen.
  assert.equal(nativeDocumentMessage(rejection('There is not enough free space.', 'SCANNER_STORAGE_FULL')), null);
  assert.equal(nativeDocumentMessage(rejection('missing', 'ENOENT')), null);
  assert.equal(nativeDocumentMessage(Object.assign(new Error('x'), { code: 22 })), null);
  assert.equal(nativeDocumentMessage(new LocalizedError('native-document.failed')), null);
  assert.equal(localizeError(new Error('Plain diagnostic')), 'Plain diagnostic');
  assert.equal(localizeError(Object.assign(new Error('No password given'), { name: 'PasswordException' })),
    t('error.pdfLocked'));
});

// Verify Signatures said "PDF > 64 MB" in English on every screen language.
test('Verify Signatures says a PDF is too large with the translated line', () => {
  const source = readFileSync(new URL('../../components/Tools/VerifySignaturesPDF.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /`PDF >/);
  assert.match(source, /failure === 'too-large'\s*\?\s*t\("native-document\.too-large"\)/);
});
