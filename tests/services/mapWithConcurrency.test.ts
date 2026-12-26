import assert from 'node:assert/strict';
import test from 'node:test';
import { inOrder, mapWithConcurrency } from '../../services/mapWithConcurrency.ts';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 1));

test('results come back in input order even when later items finish first', async () => {
  const delays = [30, 5, 20, 1, 10];
  const results = await mapWithConcurrency(delays, 2, async (delay, index) => {
    await new Promise((resolve) => setTimeout(resolve, delay));
    return `${index}:${delay}`;
  });
  assert.deepEqual(results, ['0:30', '1:5', '2:20', '3:1', '4:10']);
});

test('never runs more than the limit at once', async () => {
  let running = 0;
  let peak = 0;
  await mapWithConcurrency(Array.from({ length: 9 }, (_, index) => index), 2, async () => {
    running += 1;
    peak = Math.max(peak, running);
    await tick();
    await tick();
    running -= 1;
  });
  assert.equal(peak, 2);
});

test('a failing item rejects the whole map, as Promise.all did', async () => {
  await assert.rejects(
    mapWithConcurrency([1, 2, 3], 2, async (item) => {
      if (item === 2) throw new Error('bad item');
      return item;
    }),
    /bad item/,
  );
});

test('an empty list resolves to an empty list', async () => {
  assert.deepEqual(await mapWithConcurrency([], 2, async (item) => item), []);
});

test('inOrder hands results over in order, a few at a time, whatever finishes first', async () => {
  const delays = [20, 1, 12, 1, 5, 1];
  let running = 0;
  let peak = 0;
  const seen: number[] = [];
  for await (const index of inOrder(delays.length, 3, async (index) => {
    running += 1;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, delays[index]));
    running -= 1;
    return index;
  })) seen.push(index);
  assert.deepEqual(seen, [0, 1, 2, 3, 4, 5]);
  assert.equal(peak, 3);
});

test('when one fails or the caller stops, inOrder starts nothing more and waits for what runs', async () => {
  for (const stops of ['fails', 'caller leaves']) {
    let running = 0;
    const started: number[] = [];
    const seen: number[] = [];
    const run = async () => {
      for await (const index of inOrder(9, 3, async (index) => {
        started.push(index);
        running += 1;
        await new Promise((resolve) => setTimeout(resolve, index === 1 ? 1 : 15));
        running -= 1;
        if (index === 1 && stops === 'fails') throw new Error('bad page');
        return index;
      })) {
        seen.push(index);
        if (stops === 'caller leaves') break;
      }
    };
    if (stops === 'fails') await assert.rejects(run(), /bad page/);
    else await run();
    assert.deepEqual(seen, [0], stops);
    assert.equal(running, 0, `${stops}: nothing runs on`);
    assert.ok(started.length <= 4, `${stops}: ${started.length} started`);
  }
});
