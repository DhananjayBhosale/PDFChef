/**
 * Script-driven motion reads the same tokens as the CSS (assets/design-tokens.css, "Motion"),
 * so a duration or a curve is set in one place.
 */

/** True when the person asked for less motion: travel and scale go, a short fade stays. */
export const lessMotion = (): boolean =>
  typeof window === 'undefined' || !window.matchMedia || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const token = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** A duration token in milliseconds. A CSS minifier may write 280ms as .28s, so both are read. */
export const motionMs = (name: 'tap' | 'lift' | 'transition' | 'move' | 'sheet' | 'turn' | 'count' | 'page'): number => {
  const value = token(`--duration-${name}`);
  const amount = parseFloat(value);
  if (!Number.isFinite(amount)) return 0;
  return /[^m]s$/.test(value) ? amount * 1000 : amount;
};

export const motionEase = (name: 'settle' | 'enter' | 'turn'): string => token(`--ease-${name}`) || 'ease-out';

/** How far a move in progress (components/UI/MoveInPlace.tsx) has an item from its own place. */
export const moveOffset = (node: HTMLElement): { x: number; y: number } => {
  if (!node.dataset?.moving) return { x: 0, y: 0 };
  const matrix = new DOMMatrixReadOnly(getComputedStyle(node).transform);
  return { x: matrix.m41, y: matrix.m42 };
};

// A picture that has faded in once stays: a browser starts the fade again whenever its tile is moved in the list or copied.
if (typeof document !== 'undefined') {
  document.addEventListener?.('animationend', ({ target, animationName }) => {
    if (animationName === 'chef-appear' && target instanceof HTMLImageElement) target.dataset.drawn = '';
  });
}

const pressed = new WeakMap<HTMLElement, number>();

/** Marks the item just pressed, so the CSS can answer that one press ([data-pressed] in index.css). */
export const notePress = (node: HTMLElement): void => {
  window.clearTimeout(pressed.get(node));
  node.dataset.pressed = '';
  // A little longer than the answer itself, and no longer: Select all right after must not play it.
  pressed.set(node, window.setTimeout(() => { delete node.dataset.pressed; }, 240));
};
