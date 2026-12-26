import assert from 'node:assert/strict';
import test from 'node:test';
import { asDevice, behaviour } from './pixelWorkerNode.ts';
import { encodeInWorker, pixelJobsAtOnce, runPixelJob } from '../../services/pixelPool.ts';

// Alone in its file: after this the page does without workers.
test('a job that hangs is given up after 10 s and a moment, a long one after 30 s, and the page does the work itself', async () => {
  asDevice(4);
  behaviour.now = 'hang';
  const waits: Array<{ ms: number; run: () => void }> = [];
  const real = globalThis.setTimeout;
  Object.assign(globalThis, { setTimeout: (run: () => void, ms: number) => waits.push({ ms, run }) });
  try {
    const long = runPixelJob({ kind: 'png', data: new ArrayBuffer(8) });
    const short = encodeInWorker({} as HTMLCanvasElement, 'image/png');
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(waits.map(({ ms }) => ms), [30_000, 10_000]);
    waits[1].run();
    assert.equal(waits[2].ms, 5_000, 'an app back from the background gives its workers a moment to answer');
    waits[2].run();
    assert.deepEqual(await Promise.all([long, short]), [null, null]);
    assert.equal(pixelJobsAtOnce(), 1);
  } finally {
    globalThis.setTimeout = real;
  }
});
