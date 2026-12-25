/** Pointer gestures shared by the drags and the pulls. */

/** The click that follows a drag belongs to the drag: it opens, marks and closes nothing. */
export const dropNextClick = () => {
  const stop = () => {
    window.clearTimeout(timer);
    window.removeEventListener('click', swallow, true);
    window.removeEventListener('pointerdown', stop, true);
  };
  const swallow = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    stop();
  };
  const timer = window.setTimeout(stop, 400);
  window.addEventListener('click', swallow, true);
  window.addEventListener('pointerdown', stop, true);
};

let pressed: { node: Element; at: number } | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (event) => {
    if (event.target instanceof Element) pressed = { node: event.target, at: event.timeStamp };
  }, { capture: true, passive: true });
}

/** What the person has just pressed, with a finger, the mouse or the keyboard. Safari gives a tapped button no focus, so the press itself is kept. */
export const lastPressed = (): Element | null => {
  if (pressed?.node.isConnected && performance.now() - pressed.at < 1500) return pressed.node;
  const focused = typeof document === 'undefined' ? null : document.activeElement;
  return focused && focused !== document.body ? focused : null;
};

/** What a pull moves. */
export interface Pull {
  /** `travel`: how far the pointer has gone the way it set out, in px. `x`, `y`: where it is on the screen. */
  move(travel: number, x: number, y: number): void;
  /** The pointer let go, at `speed` px per ms that way. */
  end(speed: number): void;
  /** A second finger or the system took the pointer: back to where it was. */
  cancel(): void;
}

/** A pointer that has gone this far is pulling, not tapping. */
const SLOP = 8;
/** The speed at the end is the one of the last moments, not of the whole pull. */
const SPEED_MS = 80;

/**
 * Follows one pointer from its `down` along one axis. `begin` is asked once, when the way is clear, and
 * says what moves; null leaves the pointer alone. Returns the way to stop following it.
 */
export const followPull = (down: PointerEvent, axis: 'x' | 'y', begin: (way: 1 | -1) => Pull | null): (() => void) => {
  const at = (event: PointerEvent) => (axis === 'x' ? event.clientX : event.clientY);
  const across = (event: PointerEvent) => (axis === 'x' ? event.clientY : event.clientX);
  let pull: Pull | null = null;
  let way: 1 | -1 = 1;
  let from = 0;
  // From the first touch: a busy phone hands over a whole flick as one move.
  let trail = [{ at: at(down), time: down.timeStamp }];
  /** The last point before the final moments, so a finger that rested has no speed and a flick of one move has its own. */
  const recent = (now: number) => trail.filter((_, index) => index === trail.length - 1 || now - trail[index + 1].time < SPEED_MS);

  const stop = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('blur', onCancel);
  };
  const onCancel = (event?: Event) => {
    if (event instanceof PointerEvent && event.pointerId !== down.pointerId) return;
    stop();
    pull?.cancel();
    pull = null;
  };
  const onDown = (event: PointerEvent) => { if (event.pointerId !== down.pointerId) onCancel(); };
  const onMove = (event: PointerEvent) => {
    if (event.pointerId !== down.pointerId) return;
    if (event.pointerType === 'mouse' && event.buttons === 0) { onCancel(); return; }
    trail = [...recent(event.timeStamp), { at: at(event), time: event.timeStamp }];
    if (!pull) {
      const along = at(event) - at(down);
      const aside = Math.abs(across(event) - across(down));
      if (Math.max(Math.abs(along), aside) < SLOP) return;
      way = along < 0 ? -1 : 1;
      pull = Math.abs(along) > aside * 1.2 ? begin(way) : null;
      if (!pull) { stop(); return; }
      // From here, so nothing jumps by the distance it took to tell a pull from a tap.
      from = at(event);
    }
    pull.move((at(event) - from) * way, event.clientX, event.clientY);
  };
  const onUp = (event: PointerEvent) => {
    if (event.pointerId !== down.pointerId) return;
    stop();
    if (!pull) return;
    dropNextClick();
    const start = recent(event.timeStamp)[0];
    const time = event.timeStamp - start.time;
    pull.end(time > 0 ? ((at(event) - start.at) * way) / time : 0);
    pull = null;
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('blur', onCancel);
  return () => onCancel();
};
