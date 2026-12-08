import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createWorkerLease, type LeaseTimers } from '../../services/sharedWorkerLease.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

class FakeWorker {
  static made = 0;
  readonly id = ++FakeWorker.made;
  destroyed = false;
  destroy() { this.destroyed = true; }
}

/** Timers the test fires by hand. */
const manualTimers = () => {
  const pending = new Map<number, () => void>();
  let next = 0;
  const timers: LeaseTimers = {
    set: (callback) => { next += 1; pending.set(next, callback); return next; },
    clear: (handle) => { pending.delete(handle as number); },
  };
  const fire = () => { const calls = [...pending.values()]; pending.clear(); calls.forEach((call) => call()); };
  return { timers, fire, pending };
};

test('every document held at the same time shares one worker', () => {
  const { timers } = manualTimers();
  const lease = createWorkerLease(() => new FakeWorker(), 30_000, timers);
  const a = lease.acquire();
  const b = lease.acquire();
  assert.equal(a.worker, b.worker);
  assert.equal(lease.holders, 2);
});

test('the worker ends only after the last holder releases and the idle time passes', () => {
  const { timers, fire, pending } = manualTimers();
  const lease = createWorkerLease(() => new FakeWorker(), 30_000, timers);
  const a = lease.acquire();
  const b = lease.acquire();
  a.release();
  assert.equal(pending.size, 0, 'a holder remains, so nothing is scheduled');
  b.release();
  assert.equal(pending.size, 1);
  assert.equal(a.worker.destroyed, false, 'not ended before the idle time');
  fire();
  assert.equal(a.worker.destroyed, true);
  assert.equal(lease.current, null);
});

test('a document opened during the idle time keeps the same worker alive', () => {
  const { timers, fire, pending } = manualTimers();
  const lease = createWorkerLease(() => new FakeWorker(), 30_000, timers);
  const first = lease.acquire();
  first.release();
  const second = lease.acquire();
  assert.equal(pending.size, 0, 'the idle timer is cancelled');
  assert.equal(second.worker, first.worker);
  fire();
  assert.equal(second.worker.destroyed, false);
});

test('release is counted once, however often it is called', () => {
  const { timers } = manualTimers();
  const lease = createWorkerLease(() => new FakeWorker(), 30_000, timers);
  const a = lease.acquire();
  lease.acquire();
  a.release();
  a.release();
  assert.equal(lease.holders, 1);
});

test('after the worker ends, or dies, the next document gets a new one', () => {
  const { timers, fire } = manualTimers();
  const lease = createWorkerLease(() => new FakeWorker(), 30_000, timers);
  const first = lease.acquire();
  first.release();
  fire();
  const second = lease.acquire();
  assert.notEqual(second.worker, first.worker);
  second.worker.destroyed = true;
  const third = lease.acquire();
  assert.notEqual(third.worker, second.worker);
});

test('every PDF.js document opens on the shared worker and gives it back when destroyed', () => {
  const source = readFileSync(resolve(root, 'services/pdfBrowser.ts'), 'utf8');
  const direct = [...source.matchAll(/pdfjs\.getDocument\(/g)];
  assert.equal(direct.length, 1, 'only openDocumentTask calls getDocument');
  assert.match(source, /pdfjs\.getDocument\(\{ \.\.\.params, worker: lease\.worker \}\)/);
  const opens = [...source.matchAll(/const \{ loadingTask, release \} = openDocumentTask\(/g)].length;
  assert.equal(opens, 3, 'the shared, editable and protected loaders all use it');
  // Each loader releases on both paths: after a destroy and after a failed open.
  const releases = [...source.matchAll(/finally \{\s*release\(\);\s*\}/g)].length;
  assert.equal(releases, 6);
});
