import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import React from 'react';
import ReactDOMServer from 'react-dom/server';
import { HOLD_MS, edgeSpeed, useDragReorder } from '../../hooks/useDragReorder.ts';

/**
 * Hold a page to move it (owner, 24 Dec 2026). The browser check `verify-hold-to-move.mjs` drives the
 * same rules with real touches; here every one of them runs without a browser.
 */

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

interface Page { id: string }
type Init = Partial<{ id: number; x: number; y: number; type: string; buttons: number; key: string; at: number }>;

const WIDTH = 100;
const HEIGHT = 140;
const GAP = 10;

/** A grid of tiles, three to a row, in a window that scrolls. */
const grid = (t: TestContext, count = 9) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const listeners = new Map<string, Set<(event: never) => void>>();
  let scrollY = 0;
  const frames: Array<(now?: number) => void> = [];
  const root = { dataset: {} as Record<string, string> };
  Object.assign(globalThis as unknown as Record<string, unknown>, {
    document: { documentElement: root },
    requestAnimationFrame: (callback: () => void) => frames.push(callback),
    cancelAnimationFrame: () => { frames.length = 0; },
    window: {
      get scrollX() { return 0; },
      get scrollY() { return scrollY; },
      innerHeight: 800,
      scrollBy: (_x: number, y: number) => { scrollY = Math.max(0, scrollY + y); },
      setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
      clearTimeout: (id: NodeJS.Timeout) => clearTimeout(id),
      addEventListener: (type: string, listener: (event: never) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(listener);
      },
      removeEventListener: (type: string, listener: (event: never) => void) => { listeners.get(type)?.delete(listener); },
    },
  });
  let pages: Page[] = Array.from({ length: count }, (_, index) => ({ id: `p${index + 1}` }));
  const log: string[] = [];
  const touchMoves = new Map<string, (event: { cancelable: boolean; preventDefault: () => void }) => void>();
  const place = (index: number) => ({ left: 10 + (index % 3) * (WIDTH + GAP), top: 200 + Math.floor(index / 3) * (HEIGHT + GAP) });
  let api!: ReturnType<typeof useDragReorder<Page>>;
  const options = {
    items: pages,
    onReorder: (next: Page[]) => { pages = next; log.push(`order ${next.map((page) => page.id.slice(1)).join('')}`); },
    keyExtractor: (page: Page) => page.id,
    onDragEnd: (final: Page[]) => log.push(`end ${final.map((page) => page.id.slice(1)).join('')}`),
    onLift: (id: string) => log.push(`lift ${id}`),
    onHoldEnd: (id: string) => log.push(`let go ${id}`),
  };
  const mount = (more: { disabled?: boolean } = {}) => {
    const Harness = () => { api = useDragReorder<Page>({ ...options, ...more }); return null; };
    ReactDOMServer.renderToString(React.createElement(Harness));
    for (const { id } of pages) {
      api.registerItem(id, {
        getBoundingClientRect: () => {
          const { left, top } = place(pages.findIndex((page) => page.id === id));
          return { left, top: top - scrollY, right: left + WIDTH, bottom: top - scrollY + HEIGHT, width: WIDTH, height: HEIGHT };
        },
        addEventListener: (_type: string, listener: never) => touchMoves.set(id, listener),
      } as unknown as HTMLElement);
    }
  };
  mount();
  const fire = (type: string, init: Init = {}) => {
    const event = {
      type, pointerId: init.id ?? 1, clientX: init.x ?? 0, clientY: init.y ?? 0, pointerType: init.type ?? 'touch', buttons: init.buttons ?? 1, key: init.key, timeStamp: init.at ?? Date.now(),
      prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; },
    };
    for (const listener of [...(listeners.get(type) ?? [])]) listener(event as never);
    return event;
  };
  return {
    log,
    mount,
    fire,
    root,
    get order() { return pages.map((page) => page.id.slice(1)).join(''); },
    get lifted() { return log.some((line) => line.startsWith('lift')); },
    centre: (index: number) => { const { left, top } = place(index); return { x: left + WIDTH / 2, y: top + HEIGHT / 2 }; },
    /** A press on the item itself. `on`: the control under the pointer, if any. */
    press: (id: string, init: Init = {}, on: { hold: boolean } | null = null, primary = true) => {
      const control = on && { hasAttribute: (name: string) => name === 'data-hold' && on.hold };
      api.holdHandlers.onPointerDown({
        button: 0, pointerId: init.id ?? 1, pointerType: init.type ?? 'touch', isPrimary: primary, clientX: init.x ?? 0, clientY: init.y ?? 0, timeStamp: init.at ?? Date.now(),
        target: { closest: () => control }, currentTarget: { contains: () => true },
      } as unknown as React.PointerEvent, id);
    },
    /** Time passes, and the browser draws while it does. */
    wait: (ms: number) => { t.mock.timers.tick(ms); if (root.dataset.chefDragging === undefined) frames.splice(0).forEach((run) => run()); },
    /** Time passes on a phone too busy to draw. */
    busy: (ms: number) => t.mock.timers.tick(ms),
    frame: () => { const due = frames.splice(0); due.forEach((run) => run()); },
    get scrollY() { return scrollY; },
    listening: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
    touchMove: (id: string) => {
      let stopped = false;
      touchMoves.get(id)!({ cancelable: true, preventDefault: () => { stopped = true; } });
      return stopped;
    },
  };
};

test('a finger that rests on a page lifts it, and the page goes where the finger goes', (t) => {
  const screen = grid(t);
  const from = screen.centre(0);
  screen.press('p1', from);
  assert.equal(screen.touchMove('p1'), false, 'until it lifts, the browser may scroll with this finger');
  screen.wait(HOLD_MS - 1);
  assert.equal(screen.lifted, false);
  screen.wait(1);
  assert.deepEqual(screen.log, ['lift p1']);
  assert.equal(screen.touchMove('p1'), true, 'from here on the finger carries the page');
  assert.equal(screen.root.dataset.chefDragging, '');
  screen.fire('pointermove', screen.centre(4));
  screen.fire('pointerup', screen.centre(4));
  assert.equal(screen.order, '234516789');
  assert.deepEqual(screen.log, ['lift p1', 'order 234516789', 'let go p1', 'end 234516789']);
  assert.equal(screen.root.dataset.chefDragging, undefined);
});

test('a finger that moves first is scrolling: nothing lifts, however long it stays down', (t) => {
  const screen = grid(t);
  const { x, y } = screen.centre(3);
  screen.press('p4', { x, y });
  screen.wait(120);
  screen.fire('pointermove', { x, y: y - 11 });
  screen.wait(2000);
  screen.fire('pointerup', { x, y: y - 11 });
  assert.deepEqual(screen.log, []);
  assert.equal(screen.listening(), 0);
});

test('on a busy phone a move that comes late still counts before the hold does', (t) => {
  const screen = grid(t);
  const { x, y } = screen.centre(3);
  const down = Date.now();
  screen.press('p4', { x, y });
  screen.busy(HOLD_MS + 80);
  screen.fire('pointermove', { x, y: y - 14, at: down + 200 });
  screen.frame();
  screen.wait(1000);
  assert.deepEqual(screen.log, [], 'it was a swipe');
  screen.fire('pointerup', { x, y: y - 14 });

  screen.press('p4', { x, y });
  screen.busy(HOLD_MS);
  screen.fire('scroll');
  screen.frame();
  assert.deepEqual(screen.log, [], 'the list was still rolling');
  screen.wait(HOLD_MS);
  assert.deepEqual(screen.log, ['lift p4']);
  screen.fire('pointerup', { x, y });
});

test('a move told so late that the page was already up: the page lies down again and the list scrolls', (t) => {
  const screen = grid(t);
  const { x, y } = screen.centre(3);
  const down = Date.now();
  screen.press('p4', { x, y });
  screen.wait(HOLD_MS + 40);
  assert.deepEqual(screen.log, ['lift p4']);
  screen.fire('pointermove', { x, y: y - 160, at: down + 180 });
  assert.equal(screen.touchMove('p4'), false, 'the browser has the finger back');
  assert.equal(screen.order, '123456789');
  assert.deepEqual(screen.log, ['lift p4', 'end 123456789']);
  screen.fire('pointerup', { x, y: y - 160 });
  assert.equal(screen.root.dataset.chefDragging, undefined);
});

test('a finger that rested its time carries the page, also where the phone was too busy to lift it first', (t) => {
  const screen = grid(t);
  const down = Date.now();
  screen.press('p1', screen.centre(0));
  screen.busy(HOLD_MS + 60);
  assert.equal(screen.lifted, false, 'nothing drawn yet');
  screen.fire('pointermove', { ...screen.centre(4), at: down + HOLD_MS + 20 });
  assert.equal(screen.touchMove('p1'), true, 'the finger carries it from this move on');
  screen.frame();
  screen.fire('pointerup', screen.centre(4));
  assert.equal(screen.order, '234516789');
  assert.deepEqual(screen.log, ['lift p1', 'order 234516789', 'let go p1', 'end 234516789']);
});

test('the browser taking the finger for a scroll ends the hold', (t) => {
  const screen = grid(t);
  screen.press('p4', screen.centre(3));
  screen.wait(200);
  screen.fire('pointercancel');
  screen.wait(1000);
  assert.deepEqual(screen.log, []);
  assert.equal(screen.listening(), 0);
});

test('a tap stays a tap, and its click goes through', (t) => {
  const screen = grid(t);
  screen.press('p2', screen.centre(1));
  screen.wait(120);
  screen.fire('pointerup', screen.centre(1));
  assert.equal(screen.fire('click').stopped, false);
  screen.wait(1000);
  assert.deepEqual(screen.log, []);
});

test('a slow tap still does what a tap does, and a real hold does not', (t) => {
  const screen = grid(t);
  screen.press('p2', screen.centre(1));
  screen.wait(420);
  screen.fire('pointerup', screen.centre(1));
  assert.equal(screen.fire('click').stopped, false, 'let go after 0.42 s on the spot: the page opens or is selected');
  assert.deepEqual(screen.log, ['lift p2', 'end 123456789']);

  screen.log.length = 0;
  screen.press('p2', screen.centre(1));
  screen.wait(900);
  screen.fire('pointerup', screen.centre(1));
  assert.equal(screen.fire('click').stopped, true, 'held and put back: nothing opens');
  assert.equal(screen.fire('click').stopped, false, 'only that one click is dropped');
  assert.equal(screen.order, '123456789');
});

test('the click after a move is dropped, and one that never comes does not eat the next tap', (t) => {
  const screen = grid(t);
  const move = () => {
    screen.press('p1', screen.centre(0));
    screen.wait(HOLD_MS);
    screen.fire('pointermove', screen.centre(1));
    screen.fire('pointerup', screen.centre(1));
  };
  move();
  assert.equal(screen.fire('click').stopped, true);
  move();
  screen.fire('pointerdown', { id: 2 });
  assert.equal(screen.fire('click').stopped, false, 'the next touch is a new one');
  move();
  screen.wait(500);
  assert.equal(screen.fire('click').stopped, false);
});

test('a finger that wavers is still resting, and the page is picked up where the finger is', (t) => {
  const screen = grid(t);
  const { x, y } = screen.centre(0);
  screen.press('p1', { x, y });
  screen.fire('pointermove', { x: x + 6, y: y + 6 });
  screen.wait(HOLD_MS);
  assert.deepEqual(screen.log, ['lift p1']);
  screen.fire('pointerup', { x: x + 6, y: y + 6 });
  assert.equal(screen.order, '123456789');
});

test('a second finger is a pinch: nothing lifts', (t) => {
  const screen = grid(t);
  screen.press('p1', screen.centre(0));
  screen.wait(100);
  screen.fire('pointerdown', { id: 2, ...screen.centre(5) });
  screen.wait(1000);
  assert.deepEqual(screen.log, []);
  screen.press('p2', { id: 3 }, null, false);
  screen.wait(1000);
  assert.deepEqual(screen.log, [], 'nor does a finger that lands while another is down');
  assert.equal(screen.listening(), 0);
});

test('while a page is carried, another finger neither moves it nor drops it', (t) => {
  const screen = grid(t);
  screen.press('p1', screen.centre(0));
  screen.wait(HOLD_MS);
  screen.fire('pointermove', { id: 2, ...screen.centre(8) });
  assert.equal(screen.order, '123456789');
  screen.fire('pointerup', { id: 2, ...screen.centre(8) });
  screen.fire('pointermove', screen.centre(2));
  assert.equal(screen.order, '231456789', 'it still follows the first finger');
  screen.fire('pointerup', screen.centre(2));
});

test('a list that still rolls from the last swipe is stopped by the finger; the hold counts from there', (t) => {
  const screen = grid(t);
  screen.press('p5', screen.centre(4));
  screen.wait(250);
  screen.fire('scroll');
  screen.wait(250);
  assert.equal(screen.lifted, false);
  screen.wait(50);
  assert.equal(screen.lifted, true);
  screen.fire('pointerup', screen.centre(4));
});

test('a mouse moves a page at once, and a click with a small shake is still a click', (t) => {
  const screen = grid(t);
  const { x, y } = screen.centre(0);
  screen.press('p1', { x, y, type: 'mouse' });
  screen.wait(2000);
  assert.deepEqual(screen.log, [], 'a mouse held still lifts nothing');
  screen.fire('pointermove', { x: x + 4, y, type: 'mouse' });
  assert.deepEqual(screen.log, []);
  screen.fire('pointerup', { x: x + 4, y, type: 'mouse' });
  assert.equal(screen.fire('click').stopped, false);

  screen.press('p1', { x, y, type: 'mouse' });
  screen.fire('pointermove', { x: x + 6, y, type: 'mouse' });
  assert.deepEqual(screen.log, ['lift p1']);
  screen.fire('pointermove', { ...screen.centre(1), type: 'mouse' });
  screen.fire('pointerup', { ...screen.centre(1), type: 'mouse' });
  assert.equal(screen.order, '213456789');
  assert.equal(screen.fire('click').stopped, true);
});

test('a mouse button that came up outside the window ends the drag', (t) => {
  const screen = grid(t);
  const { x, y } = screen.centre(0);
  screen.press('p1', { x, y, type: 'mouse' });
  screen.fire('pointermove', { ...screen.centre(1), type: 'mouse' });
  screen.fire('pointermove', { ...screen.centre(8), type: 'mouse', buttons: 0 });
  assert.equal(screen.order, '213456789', 'it stays where it was last carried to');
  assert.deepEqual(screen.log.slice(-2), ['let go p1', 'end 213456789']);
});

test('the buttons on a page keep the finger, and the picture that opens the page gives it up', (t) => {
  const screen = grid(t);
  screen.press('p1', screen.centre(0), { hold: false });
  screen.wait(1000);
  assert.deepEqual(screen.log, []);
  screen.press('p1', screen.centre(0), { hold: true });
  screen.wait(HOLD_MS);
  assert.deepEqual(screen.log, ['lift p1']);
  screen.fire('pointerup', screen.centre(0));
});

test('Escape puts the page back where the drag found it, as one step', (t) => {
  const screen = grid(t);
  screen.press('p1', screen.centre(0));
  screen.wait(HOLD_MS);
  screen.fire('pointermove', screen.centre(3));
  screen.fire('pointermove', screen.centre(7));
  const key = screen.fire('keydown', { key: 'Escape' });
  assert.ok(key.prevented && key.stopped, 'Android Back arrives as Escape: it ends the drag, not the screen');
  assert.equal(screen.order, '123456789');
  assert.equal(screen.log.filter((line) => line.startsWith('end')).length, 1);
  screen.fire('pointerup', screen.centre(7));
  assert.equal(screen.fire('click').stopped, true);
  screen.wait(500);
  assert.equal(screen.listening(), 0);
});

test('one drag over many places is one step for Undo', (t) => {
  const screen = grid(t);
  screen.press('p1', screen.centre(0));
  screen.wait(HOLD_MS);
  for (let index = 1; index < 9; index += 1) screen.fire('pointermove', screen.centre(index));
  screen.fire('pointerup', screen.centre(8));
  assert.equal(screen.order, '234567891');
  assert.equal(screen.log.filter((line) => line.startsWith('order')).length, 8);
  assert.equal(screen.log.filter((line) => line.startsWith('end')).length, 1);
});

test('the phone keeps its own menu for a long press to itself while a page is held, and has it back after', (t) => {
  const screen = grid(t);
  screen.press('p1', screen.centre(0));
  assert.equal(screen.fire('contextmenu').prevented, true);
  screen.wait(HOLD_MS);
  assert.equal(screen.fire('contextmenu').prevented, true);
  screen.fire('pointerup', screen.centre(0));
  screen.wait(500);
  assert.equal(screen.fire('contextmenu').prevented, false);
  assert.equal(screen.listening(), 0);
});

test('nothing lifts while a job runs', (t) => {
  const screen = grid(t);
  screen.mount({ disabled: true });
  screen.press('p1', screen.centre(0));
  screen.wait(1000);
  screen.press('p1', { ...screen.centre(0), type: 'mouse' });
  screen.fire('pointermove', { ...screen.centre(3), type: 'mouse' });
  assert.deepEqual(screen.log, []);
});

test('every kind of ending leaves nothing behind', (t) => {
  const screen = grid(t);
  const endings: Array<() => void> = [
    () => screen.fire('pointerup', screen.centre(2)),
    () => screen.fire('pointercancel'),
    () => screen.fire('keydown', { key: 'Escape' }),
  ];
  for (const end of endings) {
    screen.press('p1', screen.centre(0));
    screen.wait(HOLD_MS);
    screen.fire('pointermove', screen.centre(2));
    end();
    screen.wait(500);
    assert.equal(screen.listening(), 0);
    assert.equal(screen.root.dataset.chefDragging, undefined);
    assert.equal(screen.touchMove('p1'), false, 'the list scrolls again');
  }
});

test('a page picked up near the edge does not set the list off; one carried there does', (t) => {
  // From 0 to 800, picked up at 760: inside the bottom zone.
  const held = { up: true, down: false };
  assert.equal(edgeSpeed(760, 0, 800, 760, held), 0);
  assert.equal(edgeSpeed(766, 0, 800, 760, held), 0);
  assert.ok(edgeSpeed(790, 0, 800, 760, held) > 0, 'further out it goes');
  assert.ok(edgeSpeed(760, 0, 800, 400, { up: true, down: true }) > 0, 'carried there from the middle, it scrolls');
  assert.equal(edgeSpeed(400, 0, 800, 400, { up: true, down: true }), 0);
  assert.ok(edgeSpeed(10, 0, 800, 400, { up: true, down: true }) < 0);
  assert.ok(edgeSpeed(-200, 0, 800, 400, { up: true, down: true }) < edgeSpeed(50, 0, 800, 400, { up: true, down: true }), 'faster the further out');

  const screen = grid(t, 30);
  const { x } = screen.centre(9);
  screen.press('p10', { x, y: 720 });
  screen.wait(HOLD_MS);
  for (let i = 0; i < 20; i += 1) screen.frame();
  assert.equal(screen.scrollY, 0);
  screen.fire('pointermove', { x, y: 500 });
  screen.frame();
  screen.fire('pointermove', { x, y: 780 });
  for (let i = 0; i < 20; i += 1) screen.frame();
  assert.ok(screen.scrollY > 100);
  screen.fire('pointerup', { x, y: 780 });
});

test('Reorder, Merge and Batch take a hold anywhere on the item; Image to PDF keeps its handle', () => {
  for (const tool of ['ReorderPDF', 'MergePDF', 'BatchPDF']) {
    const source = read(`components/Tools/${tool}.tsx`);
    assert.match(source, /holdHandlers/, tool);
    assert.match(source, /onLift/, `${tool} answers with a light tap of the phone`);
  }
  // Dragging on a page there moves the photo on it.
  assert.doesNotMatch(read('components/Tools/ImageToPDF.tsx'), /holdHandlers/);
});
