import { lessMotion, motionEase, motionMs } from '../../lib/motion.ts';

/** The page just left, held until it has turned away. */
export interface LeavingPage {
  url: string;
  /** To a later page: the old page turns away. To an earlier one: the new page turns back over it. */
  forward: boolean;
  /** Both pages have the same shape. Otherwise the old one fades: a turn would not cover it. */
  turns: boolean;
}

/** Without the Web Animations API (a very old WebView) the next page simply takes the place. */
export const canTurnPages = (): boolean => typeof Element.prototype.animate === 'function';

/** How far the reader's eye is from the page, in px: far enough for a calm perspective. */
const EYE = 1800;

/**
 * One page of paper turning about the edge its lines start from. `page` is the picture that stays,
 * `old` the layer that holds the picture being left. Transform, opacity and filter only, so the
 * compositor plays it while PDF.js works. Returns the way to end it early.
 */
export const playPageTurn = (page: HTMLElement, old: HTMLElement, { forward, turns }: LeavingPage, done: () => void): (() => void) => {
  const playing: Animation[] = [];
  const play = (node: HTMLElement, frames: Keyframe[], duration: number, easing: string) => {
    const animation = node.animate(frames, { duration, easing, fill: 'both' });
    playing.push(animation);
    return animation;
  };
  // Everything is read before the first write, so the styles are worked out once.
  const fades = lessMotion() || !turns;
  const time = motionMs(fades ? 'tap' : 'turn');
  const ease = motionEase('turn');
  const rtl = getComputedStyle(old).direction === 'rtl';
  if (fades) {
    old.style.zIndex = '2';
    play(old, [{ opacity: 1 }, { opacity: 0 }], time, 'linear').onfinish = done;
  } else {
    const paper = old.firstElementChild as HTMLElement;
    const [leaf, under] = forward ? [paper, page] : [page, paper];
    old.style.zIndex = forward ? '2' : '0';
    leaf.style.transformOrigin = rtl ? 'right center' : 'left center';
    leaf.style.backfaceVisibility = 'hidden';
    const flat = { transform: `perspective(${EYE}px) rotateY(0deg)`, filter: 'brightness(1)' };
    const lifted = { transform: `perspective(${EYE}px) rotateY(${rtl ? 90 : -90}deg)`, filter: 'brightness(0.75)' };
    // The page under the leaf lies in its shadow until the leaf is away.
    const shaded = { filter: 'brightness(0.8)' };
    const lit = { filter: 'brightness(1)' };
    play(under, forward ? [shaded, lit] : [lit, shaded], time, ease);
    play(leaf, forward ? [flat, lifted] : [lifted, flat], time, ease).onfinish = done;
  }
  return () => {
    playing.forEach((animation) => animation.cancel());
    page.style.transformOrigin = '';
    page.style.backfaceVisibility = '';
  };
};
