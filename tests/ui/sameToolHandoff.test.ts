import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { handOverOpenedPdf, isNewFileOnSameTool, sameToolScreen, takenOpenedPdfState, toolScreenKey } from '../../services/toolScreenKey.ts';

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
  const onA = { pathname: '/ocr', state: takenOpenedPdfState({ useOpenedPdf: true, openedPdfId: 'file-a' }) };
  const handB = handOverOpenedPdf('/ocr', '/ocr', 'file-b');
  const onB = { pathname: '/ocr', state: handB.state };
  assert.equal(sameToolScreen(onA, onB), false, 'file B must not land on the screen that holds file A');
  assert.equal(sameToolScreen({ pathname: '/ocr', state: null }, onB), false, 'a tool opened without a file, then handed one, starts again');
});

test('taking the handed-over file keeps the same screen', () => {
  const handed = handOverOpenedPdf('/view', '/split', 'file-b').state;
  const taken = takenOpenedPdfState({ ...handed });
  assert.equal(taken.useOpenedPdf, false);
  assert.equal(taken.openedPdfId, 'file-b');
  assert.equal(toolScreenKey('/split', taken), toolScreenKey('/split', handed));
});

test('a handoff to the tool that is already open replaces its entry, so Back leaves the tool', () => {
  assert.equal(handOverOpenedPdf('/ocr', '/ocr', 'file-b').replace, true);
  assert.equal(handOverOpenedPdf('/', '/ocr', 'file-b').replace, false);
  assert.equal(handOverOpenedPdf('/split', '/ocr', 'file-b').replace, false);
});

test('Back from a handed-over file to the old screen of the same tool is a way out (the tool asks)', () => {
  // ToolScreen's blocker lets only the same screen through without asking.
  const before = { pathname: '/ocr', state: { useOpenedPdf: false, openedPdfId: 'file-a' } };
  const after = { pathname: '/ocr', state: { useOpenedPdf: false, openedPdfId: 'file-b' } };
  assert.equal(sameToolScreen(after, before), false);
  assert.equal(sameToolScreen(after, { pathname: '/ocr', state: null }), false);
});

test('screens without a handed-over file keep the path as their key', () => {
  assert.equal(toolScreenKey('/compress', null), '/compress');
  assert.equal(toolScreenKey('/compress', undefined), '/compress');
  assert.equal(toolScreenKey('/compress', { useOpenedPdf: false }), '/compress');
  assert.equal(toolScreenKey('/compress', { useOpenedPdf: true, openedPdfId: '' }), '/compress');
  assert.equal(toolScreenKey('/compress', 'not-an-object'), '/compress');
  assert.notEqual(toolScreenKey('/compress', null), toolScreenKey('/split', null));
});

test('the reader keeps swapping its file in place (Open PDF from a result is not a handoff)', () => {
  const resultInReader = { openTools: false, openedPdfId: 'result-1', leavesWork: true };
  assert.equal(toolScreenKey('/view', resultInReader), '/view');
});

test('the route screen, the result strip, focus and both share handlers use the key', () => {
  const app = read('App.tsx');
  assert.match(app, /const screenKey = toolScreenKey\(location\.pathname, location\.state\);/);
  assert.match(app, /<div key=\{screenKey\} className="chef-enter flex-1">/);
  assert.match(read('components/UI/OutputCenter.tsx'), /\}, \[abandonPendingSave, screenKey, location\.pathname\]\);/);
  assert.match(read('components/Tool/ToolScreen.tsx'), /if \(sameToolScreen\(currentLocation, nextLocation\)\) return false;/);
  const shell = read('components/Layout/AppShell.tsx');
  assert.match(shell, /const screenKey = toolScreenKey\(path, location\.state\);/);
  assert.match(shell, /const shownPathRef = useRef\(screenKey\);\n\s+useEffect\(\(\) => \{\n\s+if \(shownPathRef\.current === screenKey\) return;\n\s+shownPathRef\.current = screenKey;/);
  assert.match(read('components/UI/FileUpload.tsx'), /state: takenOpenedPdfState\(\{ \.\.\.routeState \}\)/);
  assert.match(read('components/Layout/IosIncomingPdfHandler.tsx'), /navigate\(toolPath, handOverOpenedPdf\(window\.location\.pathname, toolPath, opened\.id\)\)/);
  assert.match(read('components/Layout/AndroidIncomingPdfHandler.tsx'), /navigate\(path, handOverOpenedPdf\(window\.location\.pathname, path, opened\.id\)\)/);
});

test('a result kept from the last file reads as an earlier result on the new file', () => {
  const onA = { key: toolScreenKey('/ocr', { useOpenedPdf: false, openedPdfId: 'file-a' }), path: '/ocr' };
  const onB = { key: toolScreenKey('/ocr', { useOpenedPdf: true, openedPdfId: 'file-b' }), path: '/ocr' };
  const takenB = { key: toolScreenKey('/ocr', { useOpenedPdf: false, openedPdfId: 'file-b' }), path: '/ocr' };
  assert.equal(isNewFileOnSameTool(onA, onB), true);
  assert.equal(isNewFileOnSameTool(onB, takenB), false, 'taking the file is the same screen');
  assert.equal(isNewFileOnSameTool(onA, { key: '/', path: '/' }), false, 'leaving the tool is not a new file');
  assert.match(read('components/UI/OutputCenter.tsx'), /if \(keep && isNewFileOnSameTool\(shown, \{ key: screenKey, path: location\.pathname \}\)\) \{\n\s+if \(workBaseRef\.current\) workBaseRef\.current\.touched = true;\n\s+setStale\(true\);/);
});

test('the share handlers fall back to a push when the paths differ only by a slash', () => {
  assert.equal(handOverOpenedPdf('/ocr/', '/ocr', 'file-b').replace, false);
  assert.equal(sameToolScreen({ pathname: '/ocr', state: { useOpenedPdf: false, openedPdfId: 'b', extra: 1 } }, { pathname: '/ocr', state: { useOpenedPdf: true, openedPdfId: 'b' } }), true);
});
