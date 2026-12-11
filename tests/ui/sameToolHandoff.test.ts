import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { toolScreenKey } from '../../services/toolScreenKey.ts';

/**
 * iPhone 18 Pro Max, 12 Dec 2026 (twice): Extract Text open on file A; file B shared into PDF Chef
 * opens in the native reader; PDF Tools → Extract Text showed file A again. The handoff
 * `navigate('/ocr', { state: { useOpenedPdf: true, openedPdfId } })` kept the same screen mounted,
 * and only a tool's empty upload zone takes a handed-over file. The screen key now includes the
 * handed-over file, so a different file starts the tool afresh with it.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

test('a different file handed to the open tool starts that tool again', () => {
  const a = toolScreenKey('/ocr', { useOpenedPdf: true, openedPdfId: 'file-a' });
  const b = toolScreenKey('/ocr', { useOpenedPdf: true, openedPdfId: 'file-b' });
  assert.notEqual(a, b, 'file B must not land on the screen that holds file A');
  assert.notEqual(toolScreenKey('/ocr', null), b, 'a tool opened without a file, then handed one, starts again');
});

test('taking the handed-over file does not start the tool again', () => {
  // FileUpload replaces the route state with { ...routeState, useOpenedPdf: false } once it takes the file.
  const handed = toolScreenKey('/split', { useOpenedPdf: true, openedPdfId: 'file-b' });
  const taken = toolScreenKey('/split', { useOpenedPdf: false, openedPdfId: 'file-b' });
  assert.equal(taken, handed);
  assert.match(read('components/UI/FileUpload.tsx'), /state: \{ \.\.\.routeState, useOpenedPdf: false \}/);
});

test('screens without a handed-over file keep the path as their key', () => {
  assert.equal(toolScreenKey('/compress', null), '/compress');
  assert.equal(toolScreenKey('/compress', undefined), '/compress');
  assert.equal(toolScreenKey('/compress', { useOpenedPdf: false }), '/compress');
  assert.equal(toolScreenKey('/compress', { openedPdfId: '' }), '/compress');
  assert.equal(toolScreenKey('/compress', 'not-an-object'), '/compress');
  assert.notEqual(toolScreenKey('/compress', null), toolScreenKey('/split', null));
});

test('the route screen uses the key, and both apps hand files over with an id', () => {
  assert.match(read('App.tsx'), /<div key=\{toolScreenKey\(location\.pathname, location\.state\)\} className="chef-enter flex-1">/);
  assert.doesNotMatch(read('App.tsx'), /<div key=\{location\.pathname\} className="chef-enter/);
  assert.match(read('components/Layout/IosIncomingPdfHandler.tsx'), /navigate\(toolPath, \{ state: \{ useOpenedPdf: true, openedPdfId: opened\.id \} \}\)/);
  assert.match(read('components/Layout/AndroidIncomingPdfHandler.tsx'), /navigate\(path, \{ state: \{ useOpenedPdf: true, openedPdfId: opened\.id \} \}\)/);
});
