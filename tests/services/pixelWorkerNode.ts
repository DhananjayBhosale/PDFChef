/** The pixel worker (`services/pixelWorker.ts`) in Node, for tests: the real jobs behind a stand-in Worker. Import this first. */
type Listener = ((event: { data: unknown }) => void) | null;
const workerSide: { postMessage(message: unknown): void; onmessage: Listener } = { postMessage: () => undefined, onmessage: null };
const answers = new Map<number, (message: unknown) => void>();
workerSide.postMessage = (message) => answers.get((message as { id: number }).id)?.(message);
Object.assign(globalThis, { self: workerSide });
// Node hands pdf-lib the PNG reader's CommonJS wrapper instead of what is in it.
const wrapper = (await import('@pdf-lib/upng')).default as unknown as { default?: object };
Object.assign(wrapper, wrapper.default);
await import('../../services/pixelWorker.ts');

export const workers: FakeWorker[] = [];
/** What a worker does with a job: the real thing, an error, a crash, or nothing at all. */
export const behaviour: { now: 'work' | 'refuse' | 'crash' | 'hang' } = { now: 'work' };

class FakeWorker {
  onmessage: Listener = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  ended = false;
  jobs = 0;
  constructor() { workers.push(this); }
  postMessage(message: { id: number }) {
    this.jobs += 1;
    const how = behaviour.now;
    if (how === 'hang') return;
    answers.set(message.id, (data) => { if (!this.ended) this.onmessage?.({ data }); });
    queueMicrotask(() => {
      if (how === 'crash') this.onerror?.();
      else if (how === 'refuse') answers.get(message.id)?.({ id: message.id, error: 'refused' });
      else workerSide.onmessage?.({ data: message });
    });
  }
  terminate() { this.ended = true; }
}

class FakeCanvas { convertToBlob() { return Promise.resolve(new Blob()); } }

// The pool's long waits (a stuck job, idle workers) must not keep the test process alive.
const start = globalThis.setTimeout;
Object.assign(globalThis, { setTimeout: (run: () => void, ms?: number) => { const timer = start(run, ms); if ((ms ?? 0) >= 1000) timer.unref(); return timer; } });

/** A device with this many cores, with or without a touch screen. */
export const asDevice = (cores: number, touch = false) => {
  Object.assign(globalThis, {
    Worker: FakeWorker,
    OffscreenCanvas: FakeCanvas,
    createImageBitmap: async () => ({ close() {} }),
    window: { matchMedia: () => ({ matches: touch }) },
  });
  Object.defineProperty(globalThis, 'navigator', { value: { hardwareConcurrency: cores }, configurable: true });
};
