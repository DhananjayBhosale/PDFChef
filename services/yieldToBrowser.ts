/**
 * Give the browser its turn (taps, painting) in the middle of long work, without a timer.
 *
 * `setTimeout(done, 0)` waits at least 4 ms once chained, and a tab in the background runs one such
 * timer a second. pdf-lib pauses this way every 50 or 100 objects, so most of the time a large PDF
 * took was these waits. A message is delivered after the same pending events, with neither limit.
 * vite.config.ts hands this to pdf-lib in place of its own wait.
 */
let channel: MessageChannel | undefined;
const waiting: Array<() => void> = [];

export const waitForTick = (): Promise<void> => new Promise((resolve) => {
  // Outside a page: Node (the tests) stays alive while a port listens, and its timers are not slowed.
  if (typeof window === 'undefined') {
    setTimeout(resolve, 0);
    return;
  }
  if (!channel) {
    channel = new MessageChannel();
    channel.port1.onmessage = () => waiting.shift()?.();
  }
  waiting.push(resolve);
  channel.port2.postMessage(0);
});

/** The next screen frame. A hidden tab gets none, so there it is the next tick, also when the tab is hidden meanwhile. */
export const nextFrame = (): Promise<void> => new Promise((resolve) => {
  if (document.hidden) {
    void waitForTick().then(resolve);
    return;
  }
  const done = () => {
    document.removeEventListener('visibilitychange', done);
    resolve();
  };
  document.addEventListener('visibilitychange', done);
  window.requestAnimationFrame(done);
});
