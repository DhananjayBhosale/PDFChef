// Real touches for the browser checks, sent the way the browser itself gets them.
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { chromium, webkit } from 'playwright';

/** `--webkit` runs a check in Safari's engine, which takes no real touches from outside: see `drawnFingers`. */
export const inWebkit = process.argv.includes('--webkit');
/** `--chrome` runs it in the Chrome that is installed here: it can be months newer than Playwright's own. */
const channel = process.argv.includes('--chrome') ? { channel: 'chrome' } : {};
export const launch = (args = []) => (inWebkit ? webkit.launch({ headless: true }) : chromium.launch({ headless: true, args, ...channel }));
/** The files for a file field. On Windows, WebKit now and then cannot read one from the disk: it gets the bytes. */
export const given = async (files) => (inWebkit ? Promise.all([files].flat().map(async (file) => (typeof file === 'string' ? { name: basename(file), mimeType: /\.pdf$/i.test(file) ? 'application/pdf' : 'image/png', buffer: await readFile(file) } : file))) : files);
/** The part of a check's name given on the command line. */
export const wanted = process.argv.slice(2).find((word) => !word.startsWith('--')) ?? '';

/** What the page has heard of the fingers, and when: printed when a check of a gesture fails. */
export const listen = (page) => page.evaluate(() => {
  window.__heard = [];
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'scroll']) {
    window.addEventListener(type, (event) => window.__heard.push(`${type.replace('pointer', '')} ${event.clientX === undefined ? '' : `${Math.round(event.clientX)},${Math.round(event.clientY)} `}at ${Math.round(event.timeStamp)} heard ${Math.round(performance.now())}`), true);
  }
});
export const heard = async (page) => `\n${(await page.evaluate(() => window.__heard.splice(0))).join('\n')}`;

const glide = async (page, move, from, to, ms) => {
  const steps = Math.max(2, Math.round(ms / 16));
  for (let step = 1; step <= steps; step += 1) {
    await move(from.x + ((to.x - from.x) * step) / steps, from.y + ((to.y - from.y) * step) / steps);
    await page.waitForTimeout(8);
  }
};

/**
 * Fingers for WebKit, made in the page: the app gets the same pointer and touch events in the same order,
 * but the browser itself does not scroll, zoom or open a menu with them.
 */
const drawnFingers = async (page) => {
  await page.evaluate(() => {
    const fingers = new Map();
    const points = new Map();
    let start = null;
    // The browser knows nothing of a finger made here, so it cannot be captured.
    Element.prototype.setPointerCapture = () => undefined;
    const send = (name, pointerId, x, y) => {
      const from = name === 'pointerdown' ? document.elementFromPoint(x, y) ?? document.body : fingers.get(pointerId) ?? document.body;
      if (name === 'pointerdown') fingers.set(pointerId, from);
      const target = from.isConnected ? from : document.body;
      const button = name === 'pointermove' ? -1 : 0;
      target.dispatchEvent(new PointerEvent(name, { bubbles: true, cancelable: true, composed: true, pointerId: 100 + pointerId, pointerType: 'touch', isPrimary: pointerId === 0, clientX: x, clientY: y, button, buttons: /up|cancel/.test(name) ? 0 : 1 }));
      const point = { identifier: pointerId, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y, target };
      if (/up|cancel/.test(name)) points.delete(pointerId); else points.set(pointerId, point);
      const touch = new Event({ pointerdown: 'touchstart', pointermove: 'touchmove', pointerup: 'touchend', pointercancel: 'touchcancel' }[name], { bubbles: true, cancelable: true });
      const list = (all) => Object.assign(all, { item: (at) => all[at] ?? null });
      const touches = [...points.values()];
      target.dispatchEvent(Object.assign(touch, { touches: list(touches), targetTouches: list(touches.filter((one) => one.target === target)), changedTouches: list([point]) }));
      if (name === 'pointerup') {
        if (start && Math.hypot(start.x - x, start.y - y) < 10) target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, detail: 1 }));
        fingers.delete(pointerId);
      } else if (name === 'pointerdown') start = { x, y };
    };
    // A whole stroke in one go: asked for step by step, each step would take a slow engine 50 ms.
    const glide = async (pointerId, from, to, ms) => {
      const began = performance.now();
      for (let part = 0; part < 1;) {
        await new Promise((next) => { setTimeout(next, 12); });
        part = Math.min(1, (performance.now() - began) / ms);
        send('pointermove', pointerId, from.x + (to.x - from.x) * part, from.y + (to.y - from.y) * part);
      }
    };
    /** The app has drawn what it heard. */
    const seen = () => new Promise((next) => { requestAnimationFrame(() => requestAnimationFrame(next)); });
    window.__touch = { send, glide, seen };
  });
  const down = new Map();
  const send = (type, id, point) => page.evaluate(([name, pointerId, x, y]) => window.__touch.send(name, pointerId, x, y), [type, id, point.x, point.y]);
  return {
    down: (x, y, id = 0) => { down.set(id, { x, y }); return send('pointerdown', id, { x, y }); },
    move(x, y, id = 0) { down.set(id, { x, y }); return send('pointermove', id, { x, y }); },
    up: (id = 0) => { const point = down.get(id); down.delete(id); return send('pointerup', id, point); },
    cancel: async () => { for (const [id, point] of down) await send('pointercancel', id, point); down.clear(); },
    glide(from, to, ms = 240, id = 0) { down.set(id, to); return page.evaluate(async ([...all]) => { await window.__touch.glide(...all); await window.__touch.seen(); }, [id, from, to, ms]); },
    /** Down, along and off again without a rest at the end. */
    flick: (from, to, ms) => page.evaluate(async ([a, b, time]) => {
      window.__touch.send('pointerdown', 0, a.x, a.y);
      await window.__touch.glide(0, a, b, time);
      window.__touch.send('pointerup', 0, b.x, b.y);
    }, [from, to, ms]),
  };
};

/** A finger, as the browser itself sees one: it may scroll, take the finger away or open a menu. */
export const fingers = async (page) => {
  if (inWebkit) return drawnFingers(page);
  const cdp = await page.context().newCDPSession(page);
  const down = new Map();
  const send = (type) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: [...down].map(([id, point]) => ({ ...point, id, radiusX: 8, radiusY: 8, force: 0.5 })) });
  return {
    down: (x, y, id = 0) => { down.set(id, { x, y }); return send('touchStart'); },
    move: (x, y, id = 0) => { down.set(id, { x, y }); return send('touchMove'); },
    // `touchEnd` lifts every finger. One of two is lifted by a move that no longer names it.
    up: (id = 0) => { down.delete(id); return send(down.size ? 'touchMove' : 'touchEnd'); },
    cancel: () => { down.clear(); return send('touchCancel'); },
    /** From one place to another in a hand's time. */
    glide(from, to, ms = 240, id = 0) { return glide(page, (x, y) => this.move(x, y, id), from, to, ms); },
    async flick(from, to, ms) { await this.down(from.x, from.y); await this.glide(from, to, ms); await this.up(); },
  };
};
