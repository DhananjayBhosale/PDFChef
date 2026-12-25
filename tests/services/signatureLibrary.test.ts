import assert from 'node:assert/strict';
import test from 'node:test';

// Audit, 25 Dec 2026, finding 10: after one failed write the app kept signatures in memory for the
// rest of the session, so the stored ones disappeared and Delete and Clear left them on the disk.

type Library = typeof import('../../services/signatureLibrary.ts');
type Request = { result?: unknown; error?: Error; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void };

/** The part of IndexedDB the library uses, over one Map that stands for the disk. */
const fakeDisk = () => {
  const disk = new Map<string, unknown>();
  const fail = { open: false, write: false, read: false };
  const open = () => {
    const request: Request = {};
    queueMicrotask(() => {
      if (fail.open) { request.error = new Error('open refused'); request.onerror?.(); return; }
      request.result = {
        objectStoreNames: { contains: () => true },
        close() {},
        transaction(_store: string, mode: string) {
          const transaction: { oncomplete?: () => void; onabort?: () => void; error?: Error; objectStore?: () => unknown } = {};
          const changes: Array<() => void> = [];
          const change = (run: () => void) => { changes.push(run); return {}; };
          transaction.objectStore = () => ({
            put: (item: { id: string }) => change(() => disk.set(item.id, item)),
            delete: (id: string) => change(() => disk.delete(id)),
            clear: () => change(() => disk.clear()),
            getAll: () => {
              const read: Request = {};
              queueMicrotask(() => { if (!fail.read) { read.result = [...disk.values()]; read.onsuccess?.(); } });
              return read;
            },
          });
          setImmediate(() => {
            if (mode === 'readwrite' ? fail.write : fail.read) { transaction.error = new Error('disk failed'); transaction.onabort?.(); return; }
            changes.forEach((run) => run());
            transaction.oncomplete?.();
          });
          return transaction;
        },
      };
      request.onsuccess?.();
    });
    return request;
  };
  return { disk, fail, indexedDB: { open } };
};

let loads = 0;
/** A fresh copy of the module, as after an app start, on the given disk. */
const start = async (indexedDB: unknown): Promise<Library> => {
  Object.defineProperty(globalThis, 'indexedDB', { value: indexedDB, configurable: true, writable: true });
  const path = `../../services/signatureLibrary.ts?start=${loads += 1}`;
  return import(path) as Promise<Library>;
};
const stamp = (name: string) => ({ dataUrl: `data:image/png;base64,${name}`, width: 10, height: 5, source: 'draw' as const });
const names = (items: Array<{ dataUrl: string }>) => items.map((item) => item.dataUrl.split(',')[1]).sort();

test('one failed save is reported, and the stored signatures stay visible and usable', async () => {
  const { disk, fail, indexedDB } = fakeDisk();
  const library = await start(indexedDB);
  const first = await library.saveSignature(stamp('first'));
  fail.write = true;
  await assert.rejects(library.saveSignature(stamp('second')));
  assert.deepEqual(names(await library.listSavedSignatures()), ['first']);
  fail.write = false;
  await library.saveSignature(stamp('third'));
  assert.deepEqual(names([...disk.values()] as Array<{ dataUrl: string }>), ['first', 'third'], 'the next save is stored again');
  await library.deleteSavedSignature(first.id);
  assert.equal(disk.has(first.id), false);
});

test('Delete and Clear remove from the disk after an earlier failure', async () => {
  const { disk, fail, indexedDB } = fakeDisk();
  const library = await start(indexedDB);
  const first = await library.saveSignature(stamp('first'));
  await library.saveSignature(stamp('second'));
  fail.write = true;
  await library.saveSignature(stamp('third')).catch(() => undefined);
  fail.write = false;
  await library.deleteSavedSignature(first.id);
  assert.equal(disk.size, 1);
  await library.clearSavedSignatures();
  assert.equal(disk.size, 0);
});

test('Delete and Clear never report success while the disk still has the signatures', async () => {
  const { disk, fail, indexedDB } = fakeDisk();
  const library = await start(indexedDB);
  const first = await library.saveSignature(stamp('first'));
  fail.write = true;
  await assert.rejects(library.deleteSavedSignature(first.id));
  await assert.rejects(library.clearSavedSignatures());
  fail.write = false;
  fail.open = true;
  await assert.rejects(library.deleteSavedSignature(first.id));
  await assert.rejects(library.clearSavedSignatures());
  assert.equal(disk.size, 1);
  fail.open = false;
  assert.deepEqual(names(await library.listSavedSignatures()), ['first']);
});

test('one failed read does not hide the stored signatures for the session', async () => {
  const { disk, fail, indexedDB } = fakeDisk();
  await (await start(indexedDB)).saveSignature(stamp('stored'));
  const library = await start(indexedDB);
  fail.open = true;
  assert.deepEqual(await library.listSavedSignatures(), [], 'nothing can be read yet');
  const kept = await library.saveSignature(stamp('session'));
  fail.open = false;
  assert.deepEqual(names(await library.listSavedSignatures()), ['session', 'stored']);
  await library.deleteSavedSignature(kept.id);
  assert.deepEqual(names(await library.listSavedSignatures()), ['stored']);
  await library.clearSavedSignatures();
  assert.equal(disk.size, 0);
});

test('without IndexedDB the list lives for the session', async () => {
  const library = await start(undefined);
  const kept = await library.saveSignature(stamp('one'));
  await library.saveSignature(stamp('two'));
  assert.deepEqual(names(await library.listSavedSignatures()), ['one', 'two']);
  await library.deleteSavedSignature(kept.id);
  assert.deepEqual(names(await library.listSavedSignatures()), ['two']);
  await library.clearSavedSignatures();
  assert.deepEqual(await library.listSavedSignatures(), []);
});
