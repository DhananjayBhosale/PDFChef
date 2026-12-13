import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as screenKey from '../../services/toolScreenKey.ts';
import { handOverOpenedPdf, takenOpenedPdfState } from '../../services/toolScreenKey.ts';
import { t } from '../../services/i18n/core.ts';

// Owner, 14 Dec 2026 (item 4, "yes, ask first"): before a PDF shared in or handed over replaces the
// file of a job that is still running, ask; only while a job runs. Also when the PDF goes to a
// different tool, whose Back would otherwise land on the first tool emptied, its job gone.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

type Asks = (current: { pathname: string; state?: unknown }, next: { pathname: string; state?: unknown }, action: string, running: boolean) => boolean;
const handoffAsks = (): Asks => {
  const asks = (screenKey as Record<string, unknown>).handoffAsks;
  assert.equal(typeof asks, 'function', 'nothing decides to ask before a handed-over PDF replaces a running job');
  return asks as Asks;
};

const onA = { pathname: '/watermark', state: takenOpenedPdfState({ useOpenedPdf: true, openedPdfId: 'file-a' }) };

test('a PDF shared into the tool whose job runs asks first', () => {
  const hand = handOverOpenedPdf('/watermark', '/watermark', 'file-b');
  assert.equal(hand.replace, true);
  assert.equal(handoffAsks()(onA, { pathname: '/watermark', state: hand.state }, 'REPLACE', true), true);
});

test('a PDF handed to a different tool while a job runs asks first (the "then Back" case)', () => {
  const hand = handOverOpenedPdf('/watermark', '/rotate', 'file-b');
  assert.equal(hand.replace, false);
  assert.equal(handoffAsks()(onA, { pathname: '/rotate', state: hand.state }, 'PUSH', true), true);
  // Recent, Read PDF and a tool's own link hand a file over the same way.
  assert.equal(handoffAsks()(onA, { pathname: '/unlock', state: { useOpenedPdf: true, openedPdfId: 'file-b' } }, 'PUSH', true), true);
});

test('only while a job runs, and never for the file the screen already took', () => {
  const asks = handoffAsks();
  const hand = handOverOpenedPdf('/watermark', '/watermark', 'file-b');
  assert.equal(asks(onA, { pathname: '/watermark', state: hand.state }, 'REPLACE', false), false, 'a loaded file with nothing running gives way as before');
  // The upload zone taking the handed file keeps the same screen: nothing to ask.
  const onB = { pathname: '/watermark', state: hand.state };
  assert.equal(asks(onB, { pathname: '/watermark', state: takenOpenedPdfState(hand.state) }, 'REPLACE', true), false);
  // Back or Forward to an entry that once handed a file over keeps the leave question.
  assert.equal(asks(onA, { pathname: '/rotate', state: { useOpenedPdf: true, openedPdfId: 'file-b' } }, 'POP', true), false);
  // A plain link, Home or a taken file's state is not a handoff.
  assert.equal(asks(onA, { pathname: '/rotate', state: null }, 'PUSH', true), false);
  assert.equal(asks(onA, { pathname: '/rotate', state: { useOpenedPdf: false, openedPdfId: 'file-b' } }, 'PUSH', true), false);
  assert.equal(asks(onA, { pathname: '/rotate', state: { useOpenedPdf: true } }, 'PUSH', true), false);
});

test('the question has its own words, and "Open PDF" goes on to the new file', () => {
  assert.equal(t('tool.handoff.title'), 'Stop the current job and open the new PDF?');
  assert.equal(t('output-center.open.pdf.5b1034'), 'Open PDF');
});

test('the screen\'s one blocker asks the handoff question before the leave rule, with the running job as ToolScreen knows it', () => {
  const screen = read('components/Tool/ToolScreen.tsx');
  assert.equal(screen.match(/useBlocker\(/g)?.length, 1);
  const blocker = screen.slice(screen.indexOf('const blocker = useBlocker('), screen.indexOf("return { askLeave, sheet:"));
  // A tool's own "Discard your unsaved edits?" still asks first; the same screen never asks.
  assert.ok(blocker.indexOf('if (leaveGuarded()) return true;') < blocker.indexOf('handoffAsks('));
  assert.ok(blocker.indexOf('if (sameToolScreen(currentLocation, nextLocation)) return false;') < blocker.indexOf('handoffAsks('));
  assert.match(blocker, /blockedHandoff\.current = handoffAsks\(currentLocation, nextLocation, historyAction, leaveState\.current\.running\);\s*if \(blockedHandoff\.current\) return true;/);
  assert.match(blocker, /if \(blockedHandoff\.current\) \{\s*askHandoff\(leave, stay\);/);
  assert.match(screen, /useDiscardPrompt\(\{ title: t\('tool\.handoff\.title'\), confirmLabel: t\('output-center\.open\.pdf\.5b1034'\) \}\)/);
  // Running is the progress line every tool shows while its job runs.
  assert.match(screen, /const leaveGuard = useScreenLeaveGuard\(holdsWork, Boolean\(progress\)\);/);
  // Both share handlers hand the file over through handOverOpenedPdf (route state useOpenedPdf).
  for (const handler of ['components/Layout/AndroidIncomingPdfHandler.tsx', 'components/Layout/IosIncomingPdfHandler.tsx']) {
    assert.match(read(handler), /handOverOpenedPdf\(window\.location\.pathname, (path|toolPath), opened\.id\)/, handler);
  }
});
