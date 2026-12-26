import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as core from '../../services/i18n/core.ts';
import * as errors from '../../services/i18n/errors.ts';
import * as format from '../../components/UI/format.ts';
import { openScreen } from './screenHarness.ts';
import {
  TAB_ENTRY,
  historyIndex,
  openedByTab,
  pathBehind,
  rememberHistoryEntry,
  returnToTools,
} from '../../components/Layout/navigationHistory.ts';
import {
  keepsMakePdfDraftOnLeave,
  makePdfDraft,
  releaseMakePdfDraft,
  type DraftPage,
} from '../../components/Tools/makePdfDraft.ts';

/**
 * Root causes 3 and 5 from the Android pass: Back replayed every tab and tool
 * visit before leaving (NAV-37), Tools home lost its place (NAV-06), Back on a
 * Preview PDF dialog left the tool (ORG-46), and Create PDF, Flatten and the
 * invoice builder dropped work with no question asked (CRT-18).
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

const recordingNavigate = () => {
  const calls: unknown[][] = [];
  const navigate = ((...args: unknown[]) => { calls.push(args); }) as Parameters<typeof returnToTools>[0];
  return { calls, navigate };
};

test('the history index is React Router idx, and anything else is the first entry', () => {
  assert.equal(historyIndex({ idx: 3, key: 'a' }), 3);
  assert.equal(historyIndex({ idx: 0 }), 0);
  assert.equal(historyIndex(null), 0);
  assert.equal(historyIndex({ idx: -1 }), 0);
  assert.equal(historyIndex({ idx: 1.5 }), 0);
  assert.equal(historyIndex({ idx: '2' }), 0);
});

test('only an entry a tab opened is marked as one', () => {
  assert.equal(openedByTab(TAB_ENTRY), true);
  assert.equal(openedByTab({ from: '/settings' }), false);
  assert.equal(openedByTab(null), false);
  assert.equal(openedByTab(undefined), false);
});

test('Tools steps back to Tools home when it is just behind, so no second copy is stacked', () => {
  // Tools home, then a tool opened from it.
  rememberHistoryEntry('/', true, 0);
  rememberHistoryEntry('/merge', true, 1);
  const fromTool = recordingNavigate();
  returnToTools(fromTool.navigate, 1);
  assert.deepEqual(fromTool.calls, [[-1]]);

  // The Recent tab took the tool's place: Tools is still just behind.
  rememberHistoryEntry('/recent', false, 1);
  const fromRecent = recordingNavigate();
  returnToTools(fromRecent.navigate, 1);
  assert.deepEqual(fromRecent.calls, [[-1]]);
});

test('Tools replaces the entry when something other than Tools home is behind it', () => {
  // Create PDF's result opened in the reader: stepping back would land in Create PDF.
  rememberHistoryEntry('/', true, 0);
  rememberHistoryEntry('/make-pdf', true, 1);
  rememberHistoryEntry('/view', true, 2);
  const { calls, navigate } = recordingNavigate();
  returnToTools(navigate, 2);
  assert.deepEqual(calls, [['/', { replace: true, state: TAB_ENTRY }]]);
});

test('a new entry forgets the forward entries it replaced, and unknown entries never step back', () => {
  rememberHistoryEntry('/', true, 0);
  rememberHistoryEntry('/split', true, 1);
  rememberHistoryEntry('/', false, 0);
  rememberHistoryEntry('/compress', true, 1);
  const stepped = recordingNavigate();
  returnToTools(stepped.navigate, 1);
  assert.deepEqual(stepped.calls, [[-1]]);

  // After a reload the entries behind are not known, so there is nothing to step back to.
  rememberHistoryEntry('/settings', true, 0);
  rememberHistoryEntry('/recent', false, 4);
  const replaced = recordingNavigate();
  returnToTools(replaced.navigate, 4);
  assert.deepEqual(replaced.calls, [['/', { replace: true, state: TAB_ENTRY }]]);
});

test('the tool header knows the path behind it only when this session saw it', () => {
  // The first entry has nothing behind it.
  rememberHistoryEntry('/split', true, 0);
  assert.equal(pathBehind(0), null);
  // Read PDF, then a tool opened from its menu: Back shows and returns to Read PDF.
  rememberHistoryEntry('/view', true, 0);
  rememberHistoryEntry('/split', true, 1);
  assert.equal(pathBehind(1), '/view');
  // After a reload the entries behind are unknown, so the header shows no Back.
  rememberHistoryEntry('/split', true, 6);
  assert.equal(pathBehind(6), null);
});

// The tab bar and the side rail are inside AppShell, where a mounted test cannot reach them.
test('moving between tabs does not stack screens for Back to replay', () => {
  const shell = read('components/Layout/AppShell.tsx');
  const tabBar = shell.slice(shell.indexOf('const TabBar'), shell.indexOf('/* ---------------------------------------------------------- Side rail'));
  assert.match(tabBar, /<Link\s+to=\{to\}\s+replace\s+state=\{TAB_ENTRY\}\s+onClick=\{pressTab\(to, navigate\)\}/);
  assert.match(shell, /rememberHistoryEntry\(location\.pathname, navigationType === 'PUSH'\)/);
});

// The place is kept outside the screen, and a mounted test loads the screen afresh each time.
test('Back to Tools does not jump to the top of the list', () => {
  assert.doesNotMatch(read('components/Layout/AppShell.tsx'), /^\s*window\.scrollTo\(\{ top: 0, behavior: 'auto' \}\);/m);
  assert.match(read('components/Tools/Dashboard.tsx'), /toolsHome\.scrollY = window\.scrollY;/);
});

const page = (name: string): DraftPage => ({
  id: name,
  file: new File(['x'], `${name}.jpg`, { type: 'image/jpeg' }),
  previewUrl: URL.createObjectURL(new Blob(['x'], { type: 'image/jpeg' })),
});

test('exported pages survive a result opened on top, and nothing else', () => {
  const pages = [page('one'), page('two')];
  makePdfDraft.pages = pages;
  makePdfDraft.exported = pages;
  // Open PDF or Show in Recent moves forward from Create PDF's entry.
  assert.equal(keepsMakePdfDraftOnLeave(2, 3), true);
  // Back, or a tab taking the same entry, lets them go.
  assert.equal(keepsMakePdfDraftOnLeave(2, 1), false);
  assert.equal(keepsMakePdfDraftOnLeave(2, 2), false);
  // A page added after the export is not exported, so Discard means discard.
  makePdfDraft.pages = [...pages, page('three')];
  assert.equal(keepsMakePdfDraftOnLeave(2, 3), false);
  makePdfDraft.pages = [];
  makePdfDraft.exported = [];
  assert.equal(keepsMakePdfDraftOnLeave(2, 3), false);
});

test('letting the draft go frees every page preview', () => {
  const pages = [page('one'), page('two')];
  makePdfDraft.pages = pages;
  makePdfDraft.typedName = 'Receipts';
  makePdfDraft.exported = pages;
  for (const { previewUrl } of pages) assert.ok(resolveObjectURL(previewUrl));
  releaseMakePdfDraft();
  for (const { previewUrl } of pages) assert.equal(resolveObjectURL(previewUrl), undefined);
  assert.deepEqual(makePdfDraft, { pages: [], typedName: null, exported: null });
});

/* The screens themselves. Node has no KeyboardEvent or HTMLElement. */

Object.assign(globalThis, {
  KeyboardEvent: class extends Event {
    key: string;
    constructor(type: string, init: { key: string; cancelable?: boolean }) { super(type, init); this.key = init.key; }
  },
  HTMLElement: class {},
});

test('the tool header draws Back only when there is a screen to go back to that is not Tools', () => {
  const header = (behind: string | null) => {
    const { calls, navigate } = recordingNavigate();
    const screen = openScreen('components/Tool/ToolTop.tsx', 'BackIfNeeded', {
      core,
      'react-router-dom': { useNavigate: () => navigate, useLocation: () => ({ pathname: '/split' }) },
      AppShell: { useToolBack: () => ({ backTab: { to: '/' } }) },
      navigationHistory: { pathBehind: () => behind },
    });
    screen.open();
    return { calls, buttons: screen.all('button') };
  };
  assert.equal(header(null).buttons.length, 0);
  assert.equal(header('/').buttons.length, 0);
  const fromReader = header('/view');
  fromReader.buttons[0].props.onClick();
  assert.deepEqual(fromReader.calls, [[-1]]);
});

test('Android Back closes a dialog first, leaves the app from Tools, and otherwise goes back', () => {
  const press = (path: string, options: { tab?: boolean; index?: number; dialog?: boolean } = {}) => {
    const { calls, navigate } = recordingNavigate();
    const done: string[] = [];
    let back = () => {};
    const screen = openScreen('components/Layout/NativeBackHandler.tsx', 'NativeBackHandler', {
      core: { Capacitor: { getPlatform: () => 'android' } },
      app: { App: {
        addListener: (_: string, listener: () => void) => { back = listener; return Promise.resolve({ remove: async () => undefined }); },
        exitApp: async () => { done.push('exit'); },
      } },
      'react-router-dom': { useNavigate: () => navigate, useLocation: () => ({ pathname: path, state: options.tab ? TAB_ENTRY : null }) },
      navigationHistory: { openedByTab, historyIndex: () => options.index ?? 0, returnToTools: () => done.push('tools') },
    });
    screen.open();
    if (options.dialog) screen.document.addEventListener('keydown', (event) => event.preventDefault());
    back();
    return [...done, ...calls];
  };
  assert.deepEqual(press('/', { dialog: true, index: 3 }), []);
  assert.deepEqual(press('/', { index: 3 }), ['exit']);
  assert.deepEqual(press('/recent', { tab: true, index: 3 }), ['tools']);
  assert.deepEqual(press('/split', { index: 1 }), [[-1]]);
  assert.deepEqual(press('/split'), [['/', { replace: true }]]);
});

test('Back on Preview PDF closes the preview, not the tool under it', () => {
  let closed = 0;
  const screen = openScreen('components/UI/PDFPreviewModal.tsx', 'PDFPreviewModal', {
    core,
    useDialogFocus: 'hooks/useDialogFocus.ts',
    usePanZoom: { usePanZoom: () => ({}) },
  });
  screen.open({ file: new File(['x'], 'a.pdf'), pageIndex: 0, pageLabel: 'a.pdf', image: 'data:x', onClose: () => { closed += 1; } });
  // Android Back reaches the page as an Escape sent to the document, which does not bubble to the window.
  const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
  screen.document.dispatchEvent(escape);
  assert.equal(closed, 1);
  assert.equal(escape.defaultPrevented, true, 'a handled Back does not also leave the tool');
  screen.close();
});

/** Stands for the Back question; `unsaved()` is what the screen last told it. */
const discardSpy = () => {
  let told = false;
  return {
    unsaved: () => told,
    useConfirmDiscard: (next: boolean) => { told = next; return { type: 'DiscardSheet', props: {} }; },
  };
};

const createPdf = (navigationType: 'POP' | 'PUSH') => {
  const guard = discardSpy();
  const history = { index: 2 };
  const screen = openScreen('components/Tools/MakePDF.tsx', 'MakePDF', {
    core, errors, format,
    makePdfDraft: { makePdfDraft, releaseMakePdfDraft, keepsMakePdfDraftOnLeave },
    useConfirmDiscard: guard,
    navigationHistory: { historyIndex: () => history.index },
    'react-router-dom': { useNavigationType: () => navigationType, useNavigate: () => () => undefined },
    jpegPhotoPdf: { createJpegPhotoPdf: async () => new Blob(['%PDF']) },
    useWorkspaceRuntime: { useHaptics: () => () => undefined, useWorkspacePlatform: () => ({ capabilities: {} }) },
    useMonetization: { useMonetization: () => ({}) },
    useOpenedPdf: { useOpenedPdf: () => ({}) },
    uuid: { v4: () => 'id' },
  });
  screen.open();
  const save = async () => { screen.one('ToolScreen').onRun(); await screen.settle(); };
  return { screen, guard, history, save };
};

test('Create PDF asks before Back drops photos that are not saved, and not once they are', async () => {
  makePdfDraft.pages = [page('one')];
  const { screen, guard, save } = createPdf('POP');
  assert.equal(guard.unsaved(), true);
  assert.equal(screen.all('DiscardSheet').length, 1, 'the question is on the screen');
  await save();
  assert.equal(guard.unsaved(), false);
  screen.close();
  releaseMakePdfDraft();
});

test('Create PDF keeps its photos for Back only, and starts empty any other way in', async () => {
  makePdfDraft.pages = [page('one')];
  assert.equal(createPdf('PUSH').guard.unsaved(), false);
  assert.deepEqual(makePdfDraft.pages, []);

  // Saved, then the result opened on top: the photos wait for Back.
  makePdfDraft.pages = [page('two')];
  const saved = createPdf('POP');
  await saved.save();
  saved.history.index = 3;
  saved.screen.close();
  assert.equal(makePdfDraft.pages.length, 1);
  // Leaving backwards lets them go.
  const left = createPdf('POP');
  left.history.index = 1;
  left.screen.close();
  assert.deepEqual(makePdfDraft.pages, []);
});

test('Flatten asks before Back drops a file that is not saved, and not once it is', async () => {
  const guard = discardSpy();
  const screen = openScreen('components/Tools/FlattenPDF.tsx', 'FlattenPDF', {
    core, errors, format,
    useConfirmDiscard: guard,
    pdfShared: { isPdfFile: () => true, downloadBlob: () => undefined },
    pdfLazy: { flattenPDF: async () => new Uint8Array(1) },
    uuid: { v4: () => 'id' },
  });
  screen.open();
  assert.equal(guard.unsaved(), false);
  screen.one('FileUpload').onFilesSelected([new File(['%PDF-1.7'], 'a.pdf', { type: 'application/pdf' })]);
  await screen.settle();
  assert.equal(guard.unsaved(), true);
  assert.equal(screen.all('DiscardSheet').length, 1, 'the question is on the screen');
  screen.one('ToolScreen').onRun();
  await screen.settle();
  assert.equal(guard.unsaved(), false);
});

test('Invoice asks before Back drops unsaved typing; a locked preview is not a save', async () => {
  const guard = discardSpy();
  let delivery = 'preview';
  const screen = openScreen('components/Tools/BusinessDocumentBuilder.tsx', 'BusinessDocumentBuilder', {
    core, errors,
    useConfirmDiscard: guard,
    pdfShared: { deliverBlob: async () => ({ status: delivery }) },
    businessDocument: {
      renderBusinessDocument: async () => new Uint8Array(1),
      businessDocumentFileName: () => 'invoice.pdf',
      totalsOf: () => ({ subtotal: 0, tax: 0, total: 0 }),
      documentDate: () => '2026-01-01', formatMoney: () => '0', decimalMarkOf: () => '.', parseDocumentNumber: () => 0, lineAmountOf: () => 0,
    },
  });
  screen.open({ kind: 'invoice' });
  assert.equal(guard.unsaved(), false);
  screen.all('textarea').at(-1)!.props.onChange({ target: { value: 'Thank you' } });
  await screen.settle(1);
  assert.equal(guard.unsaved(), true);
  assert.equal(screen.all('DiscardSheet').length, 1, 'the question is on the screen');
  const save = async () => {
    screen.all('button').find((button) => screen.text(button) === core.t('business.invoice.save'))!.props.onClick();
    await screen.settle();
  };
  await save();
  assert.equal(guard.unsaved(), true);
  delivery = 'saved';
  await save();
  assert.equal(guard.unsaved(), false);
});
