import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

/** What a sheet and a page have in common: one finger pulls them along one axis (lib/pointer.ts). */
const setUp = async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const listeners = new Map<string, Set<(event: never) => void>>();
  class PointerEventStub { constructor(init: object) { Object.assign(this, init); } }
  Object.assign(globalThis as unknown as Record<string, unknown>, {
    PointerEvent: PointerEventStub,
    window: {
      setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
      clearTimeout: (id: NodeJS.Timeout) => clearTimeout(id),
      addEventListener: (type: string, listener: (event: never) => void) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type)!.add(listener); },
      removeEventListener: (type: string, listener: (event: never) => void) => { listeners.get(type)?.delete(listener); },
    },
  });
  const { followPull } = await import('../../lib/pointer.ts');
  const at = (x: number, y: number, time: number, more = {}) => new PointerEventStub({ pointerId: 1, pointerType: 'touch', buttons: 1, clientX: x, clientY: y, timeStamp: time, preventDefault() { /* a stub */ }, stopPropagation() { /* a stub */ }, ...more }) as unknown as PointerEvent;
  const fire = (type: string, event: PointerEvent) => { for (const listener of [...(listeners.get(type) ?? [])]) listener(event as never); };
  const log: string[] = [];
  const pull = {
    move: (travel: number) => log.push(`move ${travel}`),
    end: (speed: number) => log.push(`end ${speed.toFixed(2)}`),
    cancel: () => log.push('cancel'),
  };
  return { followPull, at, fire, log, pull, listening: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0) };
};

test('a pull starts once the finger has clearly set out, and ends with its last speed', async (t) => {
  const { followPull, at, fire, log, pull, listening } = await setUp(t);
  let way = 0;
  followPull(at(200, 300, 0), 'x', (towards) => { way = towards; return pull; });
  fire('pointermove', at(195, 301, 16));
  assert.deepEqual(log, [], 'five px is still a tap');
  fire('pointermove', at(190, 301, 32));
  assert.equal(way, -1);
  fire('pointermove', at(170, 302, 48));
  fire('pointermove', at(130, 302, 64));
  fire('pointerup', at(130, 302, 72));
  assert.deepEqual(log, ['move 0', 'move 20', 'move 60', 'end 0.97']);
  t.mock.timers.tick(500);
  assert.equal(listening(), 0);
});

test('a flick that a busy phone hands over as one move has its speed; a finger that rests has none', async (t) => {
  const { followPull, at, fire, log, pull } = await setUp(t);
  followPull(at(330, 300, 0), 'x', () => pull);
  fire('pointermove', at(230, 298, 95));
  fire('pointerup', at(230, 298, 100));
  assert.deepEqual(log, ['move 0', 'end 1.00']);
  log.length = 0;
  followPull(at(330, 300, 1000), 'x', () => pull);
  fire('pointermove', at(300, 300, 1040));
  fire('pointermove', at(290, 300, 1060));
  fire('pointerup', at(290, 300, 1400));
  assert.deepEqual(log, ['move 0', 'move 10', 'end 0.00']);
  // A slow flick with a moment's stop at its end, as the browser check measured one.
  log.length = 0;
  followPull(at(330, 300, 2000), 'x', () => pull);
  for (const [x, time] of [[313, 2005], [297, 2048], [280, 2074], [263, 2105], [247, 2126], [230, 2158]]) fire('pointermove', at(x, 300, time));
  fire('pointerup', at(230, 300, 2190));
  assert.ok(Number(log.at(-1)!.slice(4)) > 0.3, log.at(-1));
});

test('a finger that goes the other way, or that nobody wants, is left alone', async (t) => {
  const { followPull, at, fire, log, pull, listening } = await setUp(t);
  followPull(at(200, 300, 0), 'x', () => pull);
  fire('pointermove', at(195, 330, 16));
  fire('pointermove', at(100, 330, 32));
  assert.deepEqual(log, []);
  followPull(at(200, 300, 0), 'y', (way) => (way > 0 ? pull : null));
  fire('pointermove', at(200, 280, 16));
  fire('pointermove', at(200, 400, 32));
  assert.deepEqual(log, []);
  assert.equal(listening(), 0);
});

test('a second finger, the system or the caller gives the sheet back', async (t) => {
  const { followPull, at, fire, log, pull, listening } = await setUp(t);
  const endings: Array<(stop: () => void) => void> = [
    () => fire('pointerdown', at(50, 50, 40, { pointerId: 2 })),
    () => fire('pointercancel', at(150, 300, 40)),
    (stop) => stop(),
    () => fire('pointermove', at(120, 300, 40, { pointerType: 'mouse', buttons: 0 })),
  ];
  for (const end of endings) {
    log.length = 0;
    const stop = followPull(at(200, 300, 0), 'x', () => pull);
    fire('pointermove', at(150, 300, 16));
    end(stop);
    fire('pointermove', at(100, 300, 60));
    assert.deepEqual(log, ['move 0', 'cancel']);
    assert.equal(listening(), 0);
  }
});
