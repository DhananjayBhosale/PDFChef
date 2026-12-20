import assert from 'node:assert/strict';
import test from 'node:test';
// Imported before `window` exists, so the module opens no BroadcastChannel that would keep Node running.
import * as workspace from '../../services/workspace.ts';

// Review C-34 / F-8: Safari's "Block All Cookies" throws SecurityError on every localStorage access,
// and a full store throws in recordSavings after Compress; both stopped the app.
test('settings, recent tools and savings work when storage is blocked or full', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const blocked = () => { throw Object.assign(new Error('The operation is insecure.'), { name: 'SecurityError' }); };
  const events: string[] = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      get localStorage() { return blocked(); },
      dispatchEvent: (event: Event) => { events.push(event.type); return true; },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
  });
  try {
    const before = workspace.getWorkspaceSettings();
    const next = workspace.updateWorkspaceSettings({ autoDownload: !before.autoDownload });
    assert.equal(workspace.getWorkspaceSettings().autoDownload, next.autoDownload, 'kept for this session');
    workspace.rememberToolUse('/merge');
    assert.equal(workspace.getRecentTools()[0]?.path, '/merge');
    assert.equal(workspace.recordSavings(1000, 400).bytesSaved >= 600, true);
    assert.ok(events.includes('pdfchef:savings-changed'));

    const full = new Map<string, string>();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: { getItem: (key: string) => full.get(key) ?? null, setItem: () => { throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' }); }, removeItem: () => undefined },
        dispatchEvent: () => true,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      },
    });
    assert.doesNotThrow(() => workspace.recordSavings(5000, 1000));
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete (globalThis as { window?: unknown }).window;
  }
});

// A write that fails on a full store must not be hidden by the older value still in the store.
test('a value kept only for this session wins over an older stored value', async () => {
  const { readStored, writeStored, removeStored } = await import('../../services/safeStorage.ts');
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const stored = new Map([['pdfchef-test-theme', 'old']]);
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: () => { throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' }); },
      removeItem: (key: string) => { stored.delete(key); },
    } },
  });
  try {
    assert.equal(writeStored('pdfchef-test-theme', 'new'), false);
    assert.equal(readStored('pdfchef-test-theme'), 'new');
    removeStored('pdfchef-test-theme');
    assert.equal(readStored('pdfchef-test-theme'), null);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete (globalThis as { window?: unknown }).window;
  }
});
