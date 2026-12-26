import assert from 'node:assert/strict';
import test from 'node:test';
import { asDevice, behaviour, workers } from './pixelWorkerNode.ts';
import { encodeInWorker, holdPixels, pixelJobsAtOnce, runPixelJob } from '../../services/pixelPool.ts';

const png = () => ({ kind: 'png' as const, data: new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')).buffer });

test('without workers every job is left to the caller', async () => {
  assert.equal(pixelJobsAtOnce(), 1);
  assert.equal(await runPixelJob(png()), null);
  assert.equal(await encodeInWorker({} as HTMLCanvasElement, 'image/png'), null);
});

test('a computer runs up to six jobs at once, a phone two, and one core stays free', () => {
  for (const [cores, touch, jobs] of [[10, false, 6], [4, false, 3], [8, true, 2], [2, true, 1], [1, false, 1]] as const) {
    asDevice(cores, touch);
    assert.equal(pixelJobsAtOnce(), jobs, `${cores} cores, touch ${touch}`);
  }
});

test('jobs are spread over the workers, and a free worker is used again', async () => {
  asDevice(4);
  const results = await Promise.all(Array.from({ length: 7 }, () => runPixelJob<'png'>(png())));
  assert.ok(results.every((result) => result?.width === 1 && result.height === 1));
  assert.deepEqual(workers.map(({ jobs }) => jobs).sort(), [2, 2, 3]);
  await runPixelJob(png());
  assert.equal(workers.length, 3);
});

test('a job the worker refuses is left to the caller, and the next one runs', async () => {
  behaviour.now = 'refuse';
  assert.equal(await runPixelJob(png()), null);
  behaviour.now = 'work';
  assert.ok(await runPixelJob(png()));
});

test('pictures wait until they fit in memory together, in order; a huge one alone always fits', async () => {
  asDevice(8, true);
  const order: string[] = [];
  const hold = (name: string, pixels: number) => holdPixels(pixels).then((release) => { order.push(name); return release; });
  const first = hold('first', 8_000_000);
  const huge = hold('huge', 100_000_000);
  const small = hold('small', 1_000);
  const releaseFirst = await first;
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(order, ['first'], 'the small one does not pass the huge one');
  releaseFirst();
  const releaseHuge = await huge;
  assert.deepEqual(order, ['first', 'huge']);
  releaseHuge();
  (await small)();
  assert.deepEqual(order, ['first', 'huge', 'small']);
  (await hold('no size', Number.NaN))();
  // A4 previews: pixels that are not whole.
  const pages = await Promise.all(Array.from({ length: 4 }, () => hold('A4', 595.28 * 0.3 * (841.89 * 0.3))));
  pages.forEach((release) => release());
  (await hold('huge again', 100_000_000))();
});

// Last: from here on the page does without workers.
test('a worker that crashes ends them all, and every job still out is left to its caller', async () => {
  asDevice(4);
  behaviour.now = 'hang';
  const waiting = runPixelJob(png());
  behaviour.now = 'crash';
  assert.deepEqual(await Promise.all([waiting, runPixelJob(png())]), [null, null]);
  assert.ok(workers.every(({ ended }) => ended));
  behaviour.now = 'work';
  assert.equal(await runPixelJob(png()), null);
  assert.equal(pixelJobsAtOnce(), 1);
});
