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
  /** The shared worker, created on first use or after it was ended. Call `release` once when done. */
  acquire(): { worker: W; release: () => void };
  /** How many acquisitions have not been released yet. */
  readonly holders: number;
  /** The worker that is alive now, if any. */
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

export function createWorkerLease<W extends LeasedWorker>(
  create: () => W,
  idleMs: number,
  timers: LeaseTimers = defaultTimers,
): WorkerLease<W> {
  let worker: W | null = null;
  let holders = 0;
  let idle: unknown = null;

  const end = () => {
    idle = null;
    if (holders > 0 || !worker) return;
    const ending = worker;
    worker = null;
    try {
      ending.destroy();
    } catch {
      // A worker that cannot be ended cleanly is dropped all the same; the next use makes a new one.
    }
  };

  return {
    acquire() {
      if (idle !== null) {
        timers.clear(idle);
        idle = null;
      }
      if (!worker || worker.destroyed) worker = create();
      holders += 1;
      const held = worker;
      let released = false;
      return {
        worker: held,
        release: () => {
          if (released) return;
          released = true;
          holders = Math.max(0, holders - 1);
          if (holders === 0 && idle === null) idle = timers.set(end, idleMs);
        },
      };
    },
    get holders() {
      return holders;
    },
    get current() {
      return worker;
    },
  };
}
