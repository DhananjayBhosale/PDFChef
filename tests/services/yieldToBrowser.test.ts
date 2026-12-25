import assert from 'node:assert/strict';
import test from 'node:test';
import { nextFrame, waitForTick } from '../../services/yieldToBrowser.ts';

test('in a page, the pause is a message and not a timer', async (context) => {
  let posted = 0;
  class Channel {
    port1: { onmessage: null | (() => void) } = { onmessage: null };
    port2 = { postMessage: () => { posted += 1; setImmediate(() => this.port1.onmessage?.()); } };
  }
  const real = { MessageChannel: globalThis.MessageChannel, window: globalThis.window };
  Object.assign(globalThis, { MessageChannel: Channel, window: {} });
  context.after(() => Object.assign(globalThis, real));
  const timers = context.mock.method(globalThis, 'setTimeout');

  const order: number[] = [];
  await Promise.all([1, 2, 3].map((n) => waitForTick().then(() => order.push(n))));
  assert.deepEqual(order, [1, 2, 3]);
  assert.equal(posted, 3);
  assert.equal(timers.mock.callCount(), 0);
});

test('a hidden tab gets the next tick instead of a screen frame, also when it is hidden while waiting', async (context) => {
  const real = { window: globalThis.window, document: globalThis.document };
  const page = Object.assign(new EventTarget(), { hidden: false });
  let frames = 0;
  // Frames never come, as in a hidden tab.
  Object.assign(globalThis, { document: page, window: { requestAnimationFrame: () => { frames += 1; } } });
  context.after(() => Object.assign(globalThis, real));

  const waiting = nextFrame();
  assert.equal(frames, 1);
  page.hidden = true;
  page.dispatchEvent(new Event('visibilitychange'));
  await waiting;
  await nextFrame();
  assert.equal(frames, 1);
});
