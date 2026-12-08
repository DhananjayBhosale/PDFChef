/**
 * One long-lived worker shared by every caller, ended once nobody has used it for a while.
 *
 * PDF.js starts a new Web Worker for each document unless it is handed one, and loading its
 * worker script into a fresh thread costs about 300 ms on a desktop (several times that on a
 * phone) on every open: each password probe, page count and preview batch. A lease hands out
 * the same worker while any document holds it, and ends it `idleMs` after the last release so
 * a phone gets the memory back when no PDF is open.
 */
export interface LeasedWorker {
  destroyed?: boolean;
  destroy(): void;
}

export interface WorkerLease<W extends LeasedWorker> {
  /**
   * The shared worker, created on first use or after it was ended. Call `release` once when done.
   * `retire` stops handing this worker out: the next `acquire` makes a fresh one, and this one ends
   * as soon as its own holders have all released. A stuck document then holds only its own worker,
   * and every document opened after it gets a free one.
   */
  acquire(): { worker: W; release: () => void; retire: () => void };
  /** How many acquisitions have not been released yet, on every worker. */
  readonly holders: number;
  /** The worker new acquisitions get now, if any. */
  readonly current: W | null;
}

export interface LeaseTimers {
  set: (callback: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
}

const defaultTimers: LeaseTimers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const destroyQuietly = (worker: LeasedWorker) => {
  try {
    worker.destroy();
  } catch {
    // A worker that cannot be ended cleanly is dropped all the same; the next use makes a new one.
  }
};

export function createWorkerLease<W extends LeasedWorker>(
  create: () => W,
  idleMs: number,
  timers: LeaseTimers = defaultTimers,
): WorkerLease<W> {
  let worker: W | null = null;
  /** Unreleased acquisitions per worker, the current one and any retired one still in use. */
  const held = new Map<W, number>();
  let idle: unknown = null;

  const countOf = (target: W) => held.get(target) ?? 0;

  const end = () => {
    idle = null;
    if (!worker || countOf(worker) > 0) return;
    const ending = worker;
    worker = null;
    held.delete(ending);
    destroyQuietly(ending);
  };

  return {
    acquire() {
      if (idle !== null) {
        timers.clear(idle);
        idle = null;
      }
      if (!worker || worker.destroyed) worker = create();
      const mine = worker;
      held.set(mine, countOf(mine) + 1);
      let released = false;
      return {
        worker: mine,
        release: () => {
          if (released) return;
          released = true;
          const left = Math.max(0, countOf(mine) - 1);
          if (left > 0) held.set(mine, left);
          else held.delete(mine);
          if (mine !== worker) {
            // A retired worker ends with its last holder; nothing new is queued on it.
            if (left === 0) destroyQuietly(mine);
            return;
          }
          if (left === 0 && idle === null) idle = timers.set(end, idleMs);
        },
        retire: () => {
          if (mine !== worker) return;
          worker = null;
          if (idle !== null) {
            timers.clear(idle);
            idle = null;
          }
          if (countOf(mine) === 0) {
            held.delete(mine);
            destroyQuietly(mine);
          }
        },
      };
    },
    get holders() {
      let total = 0;
      for (const count of held.values()) total += count;
      return total;
    },
    get current() {
      return worker;
    },
  };
}

/** What `openOnLease` needs of a loading task: PDF.js's `PDFDocumentLoadingTask` has both. */
export interface LeasedTask {
  promise: Promise<unknown>;
  destroy(): Promise<unknown>;
}

/**
 * Opens a document on the lease's worker. A synchronous throw from `open` gives the lease back
 * before it is rethrown. If the open, or later the task's `destroy`, has not settled after
 * `stallMs`, the worker is retired: the slow document keeps it, and the next open starts on a
 * fresh worker instead of queueing behind it until the page is reloaded.
 */
export function openOnLease<W extends LeasedWorker, T extends LeasedTask>(
  lease: WorkerLease<W>,
  open: (worker: W) => T,
  stallMs: number,
  timers: LeaseTimers = defaultTimers,
): { task: T; release: () => void } {
  const { worker, release, retire } = lease.acquire();
  let task: T;
  try {
    task = open(worker);
  } catch (error) {
    release();
    throw error;
  }
  const watch = (settled: Promise<unknown>) => {
    const timer = timers.set(retire, stallMs);
    const stop = () => timers.clear(timer);
    settled.then(stop, stop);
  };
  watch(task.promise);
  const destroy = task.destroy.bind(task);
  task.destroy = () => {
    const ending = destroy();
    watch(ending);
    return ending;
  };
  return { task, release };
}
