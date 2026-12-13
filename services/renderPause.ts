/**
 * A switch that holds page drawing (the Split screen's thumbnails) while a heavier job runs, so the
 * two do not compete for the phone's memory and time. Drawing waits between pages, never mid-page,
 * and carries on from the page it stopped at.
 */
export interface RenderPause {
  /** Holds drawing until the returned function is called. Holds stack; calling it twice is harmless. */
  hold: () => () => void;
  /** Resolves once nothing holds drawing; rejects if `signal` aborts first. */
  wait: (signal?: AbortSignal) => Promise<void>;
  readonly held: boolean;
}

export const createRenderPause = (): RenderPause => {
  let holds = 0;
  let waiters: Array<() => void> = [];
  const release = () => {
    const ready = waiters;
    waiters = [];
    ready.forEach((resume) => resume());
  };
  return {
    hold: () => {
      holds += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds -= 1;
        if (holds === 0) release();
      };
    },
    wait: (signal) => {
      signal?.throwIfAborted();
      if (holds === 0) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          waiters = waiters.filter((waiter) => waiter !== resume);
          reject(signal?.reason);
        };
        const resume = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        waiters.push(resume);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
    get held() {
      return holds > 0;
    },
  };
};

/** Runs `job` with drawing held, and lets drawing carry on however the job ends: done, cancelled or failed. */
export const withRenderPaused = async <T>(pause: RenderPause, job: () => Promise<T>): Promise<T> => {
  const resume = pause.hold();
  try {
    return await job();
  } finally {
    resume();
  }
};
