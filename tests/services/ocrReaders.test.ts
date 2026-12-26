import assert from 'node:assert/strict';
import test from 'node:test';
import { setDeviceMemorySource } from '../../services/imageNormalization.ts';
import { ocrReadersFor, startOcrReaders } from '../../services/ocrReaders.ts';

class Reader {
  ended = 0;
  readonly name: number;
  constructor(name: number) { this.name = name; }
  async terminate() { this.ended += 1; }
}
const team = async (count: number) => {
  const made: Reader[] = [];
  const readers = await startOcrReaders(count, async () => { const reader = new Reader(made.length); made.push(reader); return reader; });
  return { made, readers };
};

test('a computer reads with up to four, a phone with two, a phone short of memory with one', async () => {
  const device = (cores: number, touch: boolean, deviceMemory?: number) => {
    Object.assign(globalThis, { window: { matchMedia: () => ({ matches: touch }) } });
    Object.defineProperty(globalThis, 'navigator', { value: { hardwareConcurrency: cores, deviceMemory }, configurable: true });
  };
  device(10, false, 8);
  assert.equal(await ocrReadersFor(20), 4);
  assert.equal(await ocrReadersFor(3), 3, 'never more than there are pages');
  assert.equal(await ocrReadersFor(1), 1);
  device(2, false);
  assert.equal(await ocrReadersFor(20), 1, 'one core stays free');
  device(8, true, 8);
  assert.equal(await ocrReadersFor(20), 2);
  device(8, true, 2);
  assert.equal(await ocrReadersFor(20), 1);
  // The apps know the phone's memory exactly.
  device(8, true);
  setDeviceMemorySource(async () => 3.7 * 1024 ** 3);
  assert.equal(await ocrReadersFor(20), 1);
  setDeviceMemorySource(null);
});

test('no reader ever has two pages, and every page is read', async () => {
  const { made, readers } = await team(3);
  const busy = new Set<Reader>();
  const pages = await Promise.all(Array.from({ length: 10 }, (_, page) => readers.read(async (reader) => {
    assert.ok(!busy.has(reader));
    busy.add(reader);
    await new Promise((resolve) => setTimeout(resolve, 10 - page));
    busy.delete(reader);
    return page;
  })));
  assert.deepEqual(pages, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  await readers.end();
  await readers.end();
  assert.deepEqual(made.map(({ ended }) => ended), [1, 1, 1]);
});

test('one that starts is enough; none is the failure of the first', async () => {
  let start = 0;
  const readers = await startOcrReaders(3, async () => { start += 1; if (start !== 2) throw new Error(`no memory ${start}`); return new Reader(start); });
  assert.equal(await readers.read(async (reader) => reader.name), 2);
  await assert.rejects(startOcrReaders(2, async () => { throw new Error('no engine'); }), /no engine/);
});

test('the pages do not wait for a slow reader; it joins, or is ended if the run is over', async () => {
  const start: Array<(reader: Reader) => void> = [];
  const slowTeam = async () => {
    start.length = 0;
    const starting = startOcrReaders(2, () => new Promise<Reader>((resolve) => start.push(resolve)));
    const first = new Reader(0);
    start[0](first);
    return { first, readers: await starting };
  };
  const { first, readers } = await slowTeam();
  assert.equal(await readers.read(async (reader) => reader), first);
  // The only reader so far fails its page: the slow one takes it.
  const page = readers.read(async (reader) => { if (reader === first) throw new Error('out of memory'); return reader.name; });
  await new Promise((resolve) => setTimeout(resolve, 5));
  start[1](new Reader(1));
  assert.equal(await page, 1);
  assert.equal(first.ended, 1);

  const cancelled = await slowTeam();
  await cancelled.readers.end();
  const late = new Reader(1);
  start[1](late);
  await new Promise((resolve) => setTimeout(resolve));
  assert.equal(late.ended, 1);
  await assert.rejects(cancelled.readers.read(async () => 'never'), { name: 'AbortError' });
});

test('a reader that fails is dropped and another takes its page; the last one says what is wrong', async () => {
  const { made, readers } = await team(2);
  const broken = made[1];
  const read = (page: number) => readers.read(async (reader) => { if (reader === broken) throw new Error('out of memory'); return page; });
  assert.deepEqual(await Promise.all([read(1), read(2), read(3)]), [1, 2, 3]);
  assert.equal(broken.ended, 1);
  await assert.rejects(readers.read(async () => { throw new Error('bad picture'); }), /bad picture/);
  assert.equal(await read(4), 4, 'the last reader is kept');
});

test('ending them stops the pages being read and the pages waiting', async () => {
  const { readers } = await team(1);
  const reading = readers.read(() => new Promise(() => undefined));
  const waiting = readers.read(async () => 'never');
  const both = Promise.allSettled([reading, waiting]);
  await readers.end();
  for (const one of await both) assert.equal(one.status === 'rejected' && (one.reason as Error).name, 'AbortError');
});
