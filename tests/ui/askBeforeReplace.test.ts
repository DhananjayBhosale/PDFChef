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

test('a PDF opened in Read PDF from outside asks too: Open with on the web, the iPhone reader fallback, a drop', () => {
  const asks = handoffAsks();
  const opened = (screenKey as Record<string, unknown>).OPENED_IN_READER;
  assert.deepEqual(opened, { handsOverPdf: true });
  assert.equal(asks(onA, { pathname: '/view', state: opened }, 'PUSH', true), true);
  assert.equal(asks(onA, { pathname: '/view', state: opened }, 'PUSH', false), false);
  // The mark does not change Read PDF's screen key.
  assert.equal(screenKey.toolScreenKey('/view', opened), '/view');
  assert.match(read('hooks/useOpenedPdf.tsx'), /setOpenedPdfFile\(file\);\s*navigate\('\/view', \{ state: OPENED_IN_READER \}\);/);
  assert.match(read('hooks/useFileDrop.tsx'), /setOpenedPdfFile\(pdf\);\s*navigate\('\/view', \{ state: OPENED_IN_READER \}\);/);
  assert.match(read('components/Layout/IosIncomingPdfHandler.tsx'), /navigate\('\/view', \{ state: OPENED_IN_READER \}\);/);
});

test('the screen\'s one blocker asks the handoff question first, in the one sheet, while the job runs', () => {
  const screen = read('components/Tool/ToolScreen.tsx');
  assert.equal(screen.match(/useBlocker\(/g)?.length, 1);
  const blocker = screen.slice(screen.indexOf('const blocker = useBlocker('), screen.indexOf("return { askLeave, sheet:"));
  // Before a tool's own guard (Flatten and Make PDF guard any loaded file; Sign and Edit unsaved
  // edits), whose "Discard your unsaved edits?" would otherwise answer for a running job.
  assert.ok(blocker.indexOf('handoffAsks(') < blocker.indexOf('if (leaveGuarded()) return true;'));
  assert.match(blocker, /blockedHandoff\.current = handoffAsks\(currentLocation, nextLocation, historyAction, leaveState\.current\.running\);\s*if \(blockedHandoff\.current\) return true;/);
  // One sheet: the handoff gets its own words; a later question replaces it.
  assert.equal(screen.match(/useDiscardPrompt\(/g)?.length, 1);
  assert.match(blocker, /askDiscard\(leave, stay, \{ title: t\('tool\.handoff\.title'\), confirmLabel: t\('output-center\.open\.pdf\.5b1034'\) \}\);/);
  // The question goes with its navigation, and gives way to a later navigation's question.
  assert.match(blocker, /if \(blocker\.state !== 'blocked'\) \{\s*if \(handoffShown\.current\) \{ handoffShown\.current = false; closePrompt\(\); \}/);
  assert.match(blocker, /if \(handoffShown\.current\) \{ handoffShown\.current = false; closePrompt\(\); \}\s*const guard = activeLeaveGuard\(\);/);
  // A job that ends while it is open: on to the new PDF, unless the tool's own guard holds unsaved
  // work (a failed save keeps Edit PDF's edits), which then asks its own question.
  assert.match(blocker, /if \(!handoffShown\.current \|\| running\) return;[\s\S]*?if \(!leaveGuarded\(\)\) \{ leave\(\); return; \}[\s\S]*?if \(guard\?\.ask\) guard\.ask\(leave, stay\);/);
  // Running: the progress line, or `running` for tools that draw none.
  assert.match(screen, /const leaveGuard = useScreenLeaveGuard\(holdsWork, Boolean\(progress\) \|\| Boolean\(running\)\);/);
  for (const tool of ['ComparePDF', 'MakeFillable', 'SignPDF', 'EditPDF']) {
    assert.match(read(`components/Tools/${tool}.tsx`), /running=\{status\.isProcessing\}/, tool);
  }
  assert.match(read('components/Tools/EditPDF.tsx'), /<ToolLeaveGuard holdsWork=\{hasUnsavedEdits\} running=\{status\.isProcessing\}>/);
  // Both share handlers hand the file over through handOverOpenedPdf (route state useOpenedPdf).
  for (const handler of ['components/Layout/AndroidIncomingPdfHandler.tsx', 'components/Layout/IosIncomingPdfHandler.tsx']) {
    assert.match(read(handler), /handOverOpenedPdf\(window\.location\.pathname, (path|toolPath), opened\.id\)/, handler);
  }
});

test('a prompt takes its words per question, and closes without an answer', () => {
  const prompt = read('hooks/useConfirmDiscard.tsx');
  assert.match(prompt, /title=\{pending\?\.words\?\.title \?\? options\.title \?\? t\('edit-pdf\.discard\.your\.unsaved\.edits\.1575c6'\)\}/);
  assert.match(prompt, /confirmLabel=\{pending\?\.words\?\.confirmLabel \?\? t\('edit-pdf\.discard\.eb1a70'\)\}/);
  assert.match(prompt, /const close = useCallback\(\(\) => setPending\(null\), \[\]\);/);
  // A guard's flag is current before the tool screen's effects read it (a job that ends and saves
  // in the same commit must not leave a stale "Discard your unsaved edits?").
  assert.match(prompt, /useLayoutEffect\(\(\) => \{\s*guard\.current\.active = active;/);
});
