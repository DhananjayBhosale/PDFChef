import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import * as core from '../../services/i18n/core.ts';
import { openScreen } from './screenHarness.ts';

// The app shell: tool header links, and Recent and Settings across tabs.

// Research r2 (web-lead decision): tablet portrait, 768 px and wider, gets the same links; phones
// under 768 px keep only Tools.
test('wide tool headers reach Recent and Settings in one click; phones keep only Tools', () => {
  const header = (wide: boolean) => {
    const screen = openScreen('components/Tool/ToolTop.tsx', 'ToolTop', {
      core,
      useMediaQuery: { useWide: () => wide, useHeaderLinks: () => wide },
      'react-router-dom': { useNavigate: () => () => undefined, useLocation: () => ({ pathname: '/merge' }) },
      AppShell: {
        useToolBack: () => ({ backTab: { to: '/' } }),
        usePrimaryNav: () => ({ label: 'Main', items: [{ to: '/', label: 'Tools', linkProps: { to: '/' } }] }),
      },
    });
    screen.open({ title: 'Merge PDF' });
    return screen;
  };
  assert.equal(header(true).all('DesktopNavLinks').length, 1);
  assert.equal(header(false).all('DesktopNavLinks').length, 0);
  assert.equal(header(false).all('BackOrTools').length, 1);
  // The reader draws its own header, and is too large to mount for two links.
  assert.match(readFileSync(new URL('../../components/Tools/ViewPDF.tsx', import.meta.url), 'utf8'), /\{links && \(\s*<nav ref=\{navFit\.ref\}[^>]*className="tk-topnav">\s*<DesktopNavLinks /);
});

test('another tab follows Recent and Settings without a reload (desktop-11)', async () => {
  const sent: unknown[] = [];
  let hear = (_: { data: string }) => {};
  // IndexedDB in outline: every request and transaction succeeds, and holds nothing.
  const request = (result?: unknown) => {
    const made = { result, onsuccess: () => {} };
    setImmediate(() => made.onsuccess());
    return made;
  };
  const store = { delete() {}, clear() {}, put() {}, get: () => request({}), openCursor: () => request(null), count: () => request(0) };
  const db = { close() {}, transaction: () => ({ objectStore: () => store, set oncomplete(done: () => void) { setImmediate(done); } }) };
  Object.assign(globalThis, {
    window: new EventTarget(),
    indexedDB: { open: () => request(db) },
    BroadcastChannel: class {
      name: string;
      constructor(name: string) { this.name = name; }
      addEventListener(_: string, listener: typeof hear) { hear = listener; }
      postMessage(message: unknown) { sent.push([this.name, message]); }
    },
  });
  const workspace = await import('../../services/workspace.ts');
  const changes = [
    () => workspace.recordOutput(new Blob(['x']), 'a.pdf', 'application/pdf', '/merge', true),
    () => workspace.renameOutput('1', 'b.pdf'),
    () => workspace.deleteOutput('1'),
    () => workspace.clearOutputDocuments(),
    () => workspace.clearOutputs(),
  ];
  for (const change of changes) {
    sent.length = 0;
    await change();
    assert.deepEqual(sent, [['pdfchef-workspace', 'records']], String(change));
  }
  const followed: string[] = [];
  for (const name of [workspace.RECORDS_CHANGED_EVENT, 'pdfchef:settings-changed']) window.addEventListener(name, () => followed.push(name));
  hear({ data: 'records' });
  window.dispatchEvent(Object.assign(new Event('storage'), { key: workspace.WORKSPACE_SETTINGS_KEY }));
  assert.deepEqual(followed, [workspace.RECORDS_CHANGED_EVENT, 'pdfchef:settings-changed']);
  assert.match(readFileSync(new URL('../../components/Pages/SettingsPage.tsx', import.meta.url), 'utf8'), /window\.addEventListener\('pdfchef:settings-changed', follow\);/);
});
