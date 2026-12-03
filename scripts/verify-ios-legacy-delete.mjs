// Proves, on real WebKit IndexedDB, that the iOS workspace platform deletes the old
// version's IndexedDB copies (services/platform/capacitor/iosDocumentServices.ts).
// No dev server, no dist/: bundles a small entry with rolldown and serves it with page.route.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';
import { webkit } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = process.env.PDF_CHEF_LEGACY_DELETE_OUTPUT
  || path.join(root, 'output/ios/release-1.4.0-12/legacy-delete');
await mkdir(out, { recursive: true });
const origin = 'http://localhost:4199';

const entrySource = `
import { recordOutput } from ${JSON.stringify(path.join(root, 'services/workspace.ts'))};
import { createIOSWorkspacePlatform } from ${JSON.stringify(path.join(root, 'services/platform/capacitor/iosDocumentServices.ts'))};
import { LEGACY_WORKSPACE_MIGRATION_JOURNAL_KEY } from ${JSON.stringify(path.join(root, 'services/platform/capacitor/legacyWorkspaceMigration.ts'))};

// In-memory stand-in for the native bridge (modelled on MigrationBridge in
// tests/platform/legacyWorkspaceMigration.test.ts, deletes allowed).
class FakeBridge {
  documents = new Map();
  next = 1;
  async retain(input, metadata) {
    const bytes = new Uint8Array(await new Response(input).arrayBuffer());
    const document = { ref: 'native-' + this.next++, name: metadata.name, mimeType: metadata.mimeType,
      sizeBytes: bytes.byteLength, contentHash: null, retainedAt: 500 };
    this.documents.set(document.ref, document);
    return document;
  }
  open(ref) { if (!this.documents.has(ref)) throw new Error('missing'); return new Blob(['x']).stream(); }
  async stat(ref) { const d = this.documents.get(ref); if (!d) throw new Error('missing'); return d; }
  async exists(ref) { return this.documents.has(ref); }
  async openReader() { return { action: 'closed' }; }
  async scanDocument() { return { status: 'cancelled' }; }
  async setLanguage() {}
  async listDocuments() { return [...this.documents.values()].map(document => ({ document, available: true, pending: false })); }
  async rename(ref, name) { const r = { ...(await this.stat(ref)), name }; this.documents.set(ref, r); return r; }
  async delete(ref) { this.documents.delete(ref); }
  async clear() { this.documents.clear(); }
  async storageInformation() { return { retainedBytes: 0, availableBytes: null, capacityBytes: null }; }
  async takePendingImports() { return []; }
  async acknowledgePendingImports() {}
  async startPendingImportDelivery(consume) { await consume([]); return async () => undefined; }
  async pickDocuments() { return []; }
  async exportDocument() {}
  async shareDocument() {}
  async signalHaptic() {}
  async getApplicationMetadata() { return { name: 'PDF Chef', version: '1', build: '1' }; }
}

const readIds = () => new Promise((resolve, reject) => {
  const request = indexedDB.open('pdfchef-local-workspace', 1);
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const db = request.result;
    if (!db.objectStoreNames.contains('outputs')) { db.close(); resolve([]); return; }
    const all = db.transaction('outputs', 'readonly').objectStore('outputs').getAll();
    all.onsuccess = () => { db.close(); resolve(all.result.map(v => v.id).sort()); };
    all.onerror = () => { db.close(); reject(all.error); };
  };
});

const bridge = new FakeBridge();
const platforms = [];
window.h = {
  // Seed the way the old web app did: the real writer in services/workspace.ts.
  async seed() {
    const a = await recordOutput(new Blob([new Uint8Array([1, 2, 3])], { type: 'application/pdf' }), 'a.pdf', 'application/pdf', '/compress-pdf', true);
    const b = await recordOutput(new Blob([new Uint8Array([4, 5, 6, 7])], { type: 'application/pdf' }), 'b.pdf', 'application/pdf', '/merge-pdf', true);
    return [a.id, b.id].sort();
  },
  idbIds: readIds,
  async launch() {
    const platform = createIOSWorkspacePlatform({ bridge }); // default real IndexedDB source, localStorage journal and Recent
    platforms.push(platform);
    await platform.ready;
    return platforms.length - 1;
  },
  async list(index = platforms.length - 1) { return (await platforms[index].records.list()).map(r => r.entry.id).sort(); },
  deleteRecord: (id, i = platforms.length - 1) => platforms[i].records.delete(id),
  clearDocuments: (i = platforms.length - 1) => platforms[i].records.clearDocuments(),
  clearRecords: (i = platforms.length - 1) => platforms[i].records.clearRecords(),
  nativeCount: () => bridge.documents.size,
  markPending(id) {
    const key = ${JSON.stringify('pdf-chef:legacy-workspace-migration:v1')};
    const entries = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify(entries.map(e => e.legacyId === id ? { ...e, status: 'pending' } : e)));
  },
  journal() { return JSON.parse(localStorage.getItem(${JSON.stringify('pdf-chef:legacy-workspace-migration:v1')}) ?? '[]'); },
  async disposeAll() { await Promise.all(platforms.map(p => p.dispose())); },
  journalKey: LEGACY_WORKSPACE_MIGRATION_JOURNAL_KEY,
};
`;
await writeFile(path.join(out, 'entry.ts'), entrySource);
const bundle = await rolldown({
  input: path.join(out, 'entry.ts'),
  platform: 'browser',
  cwd: root,
  logLevel: 'silent',
});
await bundle.write({ file: path.join(out, 'bundle.js'), format: 'iife', sourcemap: false });
await bundle.close();
const bundleCode = await (await import('node:fs/promises')).readFile(path.join(out, 'bundle.js'), 'utf8');
const html = '<!doctype html><meta charset="utf-8"><title>legacy delete</title><script src="/bundle.js"></script><body>ok</body>';

const results = [];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' :: ' + JSON.stringify(detail)}`);
};

// Fresh WebKit profile per scenario (fresh IndexedDB and localStorage). A persistent
// context is required: Playwright's ephemeral WebKit context cannot store Blobs in
// IndexedDB ("transaction failed" on put), unlike the app's real WKWebView.
const scenario = async (body) => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'pdfchef-legacy-delete-'));
  const context = await webkit.launchPersistentContext(profile, { headless: true, serviceWorkers: 'block' });
  await context.route(`${origin}/**`, route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/bundle.js') return route.fulfill({ contentType: 'text/javascript', body: bundleCode });
    return route.fulfill({ contentType: 'text/html', body: html });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${origin}/`);
  await page.waitForFunction(() => !!window.h);
  try { await body(page); } finally {
    if (errors.length) console.log('page errors:', errors.join(' | '));
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
};
const H = (page, fn, ...args) => page.evaluate(([name, a]) => window.h[name](...a), [fn, args]);

{
  // 1, 2, 5
  await scenario(async page => {
    const ids = await H(page, 'seed');
    assert.equal(ids.length, 2);
    await H(page, 'launch');
    const listed = await H(page, 'list');
    check('1. both results listed after ready', same(listed, ids), { listed, ids });
    check('1. both originals still in IndexedDB', same(await H(page, 'idbIds'), ids), await H(page, 'idbIds'));
    const nativeBefore = await H(page, 'nativeCount');
    await H(page, 'deleteRecord', ids[0]);
    const left = await H(page, 'idbIds');
    check('2. delete(one id) removes its original and keeps the other', same(left, [ids[1]]), left);
    check('2. delete(one id) removes it from records.list', same(await H(page, 'list'), [ids[1]]), await H(page, 'list'));
    check('2. native copy deleted too', nativeBefore === 2 && await H(page, 'nativeCount') === 1, await H(page, 'nativeCount'));
    // 5: relaunch on the same IndexedDB and localStorage
    await H(page, 'launch');
    const relaunchIdb = await H(page, 'idbIds');
    const relaunchList = await H(page, 'list');
    check('5. relaunch does not import the deleted result again', same(relaunchList, [ids[1]]) && same(relaunchIdb, [ids[1]]) && await H(page, 'nativeCount') === 1,
      { relaunchList, relaunchIdb, native: await H(page, 'nativeCount') });
    await H(page, 'disposeAll');
  });

  // 3
  await scenario(async page => {
    const ids = await H(page, 'seed');
    await H(page, 'launch');
    assert(same(await H(page, 'idbIds'), ids));
    await H(page, 'clearDocuments');
    const idb = await H(page, 'idbIds');
    const listed = await H(page, 'list');
    check('3. clearDocuments empties IndexedDB outputs', idb.length === 0, idb);
    check('3. clearDocuments keeps the rows in records.list', same(listed, ids) && await H(page, 'nativeCount') === 0, { listed, native: await H(page, 'nativeCount') });
    await H(page, 'disposeAll');
  });

  // 4
  await scenario(async page => {
    const ids = await H(page, 'seed');
    await H(page, 'launch');
    await H(page, 'markPending', ids[0]);
    await H(page, 'clearRecords');
    const idb = await H(page, 'idbIds');
    check('4. clearRecords leaves only the pending import original', same(idb, [ids[0]]), { idb, pending: ids[0], journal: await H(page, 'journal') });
    await H(page, 'disposeAll');
  });
}

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} assertions passed`);
process.exit(failed.length ? 1 : 0);
