import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkerLease, openOnLease, type LeaseTimers } from '../../services/sharedWorkerLease.ts';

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

/** A loading task whose open and destroy settle when the test says so. */
const fakeTask = () => {
  let settleOpen!: () => void;
  let failOpen!: (error: Error) => void;
  let settleDestroy!: () => void;
  const task = {
    promise: new Promise<void>((resolve, reject) => { settleOpen = resolve; failOpen = reject; }),
    destroyCalls: 0,
    destroy() { task.destroyCalls += 1; return new Promise<void>((resolve) => { settleDestroy = resolve; }); },
  };
  return { task, settleOpen: () => settleOpen(), failOpen: (error: Error) => failOpen(error), settleDestroy: () => settleDestroy() };
};
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test('a throw while opening gives the lease back', () => {
  const { timers } = manualTimers();
  const lease = createWorkerLease(() => new FakeWorker(), 30_000, timers);
  assert.throws(() => openOnLease(lease, () => { throw new TypeError('bad params'); }, 15_000, timers), /bad params/);
  assert.equal(lease.holders, 0);
});

test('an open that never settles retires the worker, so the next document gets a fresh one', async () => {
  const { timers, fire } = manualTimers();
  const lease = createWorkerLease(() => new FakeWorker(), 30_000, timers);
  const stuck = fakeTask();
  let stuckWorker: FakeWorker | null = null;
  const opened = openOnLease(lease, (worker) => { stuckWorker = worker; return stuck.task; }, 15_000, timers);
  fire(); // 15 s pass with the open still running
  let nextWorker: FakeWorker | null = null;
  const next = fakeTask();
  openOnLease(lease, (worker) => { nextWorker = worker; return next.task; }, 15_000, timers);
  assert.ok(nextWorker && stuckWorker);
  assert.notEqual(nextWorker, stuckWorker, 'the next open does not queue behind the stuck one');
  assert.equal(stuckWorker!.destroyed, false, 'the stuck document keeps its worker while it holds it');
  // When the stuck document is finally given back, its retired worker ends at once.
  opened.release();
  assert.equal(stuckWorker!.destroyed, true);
});

test('an open that settles in time keeps the shared worker', async () => {
  const { timers, pending } = manualTimers();
  const lease = createWorkerLease(() => new FakeWorker(), 30_000, timers);
  const quick = fakeTask();
  const first = openOnLease(lease, () => quick.task, 15_000, timers);
  quick.settleOpen();
  await tick();
  assert.equal(pending.size, 0, 'the stall timer is cleared once the open settles');
  const before = lease.current;
  openOnLease(lease, () => fakeTask().task, 15_000, timers);
  assert.equal(lease.current, before);
  first.release();
});

test('a destroy that never settles retires the worker too', async () => {
  const { timers, fire } = manualTimers();
  const lease = createWorkerLease(() => new FakeWorker(), 30_000, timers);
  const held = fakeTask();
  const { task } = openOnLease(lease, () => held.task, 15_000, timers);
  held.settleOpen();
  await tick();
  const shared = lease.current;
  void task.destroy();
  assert.equal(held.task.destroyCalls, 1);
  fire(); // 15 s and the destroy is still running
  assert.equal(lease.current, null);
  const next = openOnLease(lease, () => fakeTask().task, 15_000, timers);
  assert.notEqual(lease.current, shared);
  next.release();
});

test('retiring from an old acquisition does not retire the worker that replaced it', () => {
  const { timers } = manualTimers();
  const lease = createWorkerLease(() => new FakeWorker(), 30_000, timers);
  const first = lease.acquire();
  first.retire();
  const second = lease.acquire();
  first.retire();
  assert.equal(lease.current, second.worker);
  first.release();
  second.release();
  assert.equal(lease.holders, 0);
});
