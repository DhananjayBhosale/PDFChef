import { leaveGhost } from '../../lib/ghost.ts';
import { lessMotion, motionEase, motionMs } from '../../lib/motion.ts';

/** The large preview grows out of the small page that opened it, and shrinks back into it. */

export interface Box { left: number; top: number; width: number; height: number }

const fit = (shape: number, { left, top, width, height }: Box): Box => {
  const w = Math.min(width, height * shape);
  const h = w / shape;
  return { left: left + (width - w) / 2, top: top + (height - h) / 2, width: w, height: h };
};

/** The page itself inside its picture element, on the screen. Null for one that is turned, cut or not drawn: it would not grow into the same page. */
export const pageBox = (img: HTMLImageElement): Box | null => {
  const { left, top, width, height } = img.getBoundingClientRect();
  if (!img.naturalWidth || width < 8 || height < 8) return null;
  const style = getComputedStyle(img);
  for (let node: HTMLElement | null = img; node && node !== document.body; node = node.parentElement) {
    const { transform, rotate } = getComputedStyle(node);
    if (rotate && rotate !== 'none') return null;
    const matrix = transform === 'none' ? null : new DOMMatrixReadOnly(transform);
    if (matrix && (Math.abs(matrix.b) > 0.01 || matrix.a < 0)) return null;
  }
  const shape = img.naturalWidth / img.naturalHeight;
  if (style.objectFit === 'contain' || style.objectFit === 'scale-down') {
    const scale = width / (img.offsetWidth || width);
    const [t, r, b, l] = [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map((side) => parseFloat(side) * scale || 0);
    return fit(shape, { left: left + l, top: top + t, width: width - l - r, height: height - t - b });
  }
  return Math.abs(width / height / shape - 1) < 0.03 ? { left, top, width, height } : null;
};

const largest = (images: Iterable<HTMLImageElement>): HTMLImageElement | null => {
  let best: HTMLImageElement | null = null;
  for (const image of images) if (!best || image.offsetWidth * image.offsetHeight > best.offsetWidth * best.offsetHeight) best = image;
  return best;
};

/** The small page a large preview was opened from, and the page it showed first. */
export interface OpenedFrom { page: number; small: HTMLImageElement }

const tilesOf = (page: number) => [...document.querySelectorAll(`[data-peek-page="${page}"]`)].filter((tile) => !tile.closest('[data-ghost]'));

/** The small page in the tile, the row or the button that was pressed; without a press, the one tile that page has. */
export const openedFrom = (page: number, pressed: Element | null): OpenedFrom | null => {
  const tiles = tilesOf(page);
  const tile = pressed?.closest('[data-peek-page]') ?? (tiles.length === 1 ? tiles[0] : pressed?.closest('button, [role="button"]'));
  const small = largest(tile?.querySelectorAll('img') ?? []);
  return small && { page, small };
};

/** Where the page now in view lives: its own tile, or what opened the preview when the screen shows no tile for it. Of two tiles for one page (Reorder can hold it twice) neither is it. */
export const smallPageOf = (page: number, opened: OpenedFrom | null): HTMLImageElement | null => {
  if (opened?.page !== page) {
    const tiles = tilesOf(page);
    if (tiles.length) return tiles.length === 1 ? largest(tiles[0].querySelectorAll('img')) : null;
  }
  return opened?.small.isConnected ? opened.small : null;
};

export const inSight = ({ left, top, width, height }: Box) =>
  left + width / 2 > 0 && left + width / 2 < window.innerWidth && top + height / 2 > 0 && top + height / 2 < window.innerHeight;

/** Lays a loose page over everything at `box`. */
const lay = <T extends HTMLElement>(node: T, box: Box): T => {
  node.className = '';
  node.dataset.ghost = '';
  node.style.cssText = `position:fixed;z-index:101;left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;max-width:none;transform-origin:0 0;background:#fff;border-radius:2px;box-shadow:var(--elevation-sheet)`;
  return node;
};

/** A loose copy of a page that is on the screen. Drawn from it, as a new picture element is blank until it has loaded, be it for one frame. */
export const paper = (page: HTMLImageElement, box: Box): HTMLCanvasElement => {
  const node = document.createElement('canvas');
  const share = Math.min(1, (box.width * Math.min(3, window.devicePixelRatio || 1)) / page.naturalWidth);
  node.width = Math.round(page.naturalWidth * share);
  node.height = Math.round(page.naturalHeight * share);
  node.getContext('2d')?.drawImage(page, 0, 0, node.width, node.height);
  return lay(node, box);
};

const from = (start: Box, end: Box) => `translate(${start.left - end.left}px, ${start.top - end.top}px) scale(${start.width / end.width}, ${start.height / end.height})`;

/** The page as the person sees it: its element, and where it is on the screen. */
export interface LoosePage { box: Box; node: HTMLElement }

export interface Flight {
  /** The real page is drawn and on the screen: it takes the place of the small one. */
  handOver(picture: HTMLElement): void;
  /** Where the page is now, on the screen; null once handed over. */
  now(): LoosePage | null;
  stop(): void;
}

/** Grows the small page to the size the large one will have inside `frame`. It stays there, a little soft, until the real one is drawn. */
export const growFrom = (small: HTMLImageElement, frame: HTMLElement): Flight | null => {
  if (lessMotion() || typeof small.animate !== 'function') return null;
  const start = pageBox(small);
  if (!start || !inSight(start)) return null;
  const r = frame.getBoundingClientRect();
  const pad = parseFloat(getComputedStyle(frame).paddingLeft) || 0;
  const end = fit(small.naturalWidth / small.naturalHeight, { left: r.left + pad, top: r.top + pad, width: r.width - 2 * pad, height: r.height - 2 * pad });
  if (!(end.width > 0)) return null;
  const node = paper(small, end);
  document.body.append(node);
  small.style.visibility = 'hidden';
  const flying = node.animate([{ transform: from(start, end) }, { transform: 'none' }], { duration: motionMs('sheet'), easing: motionEase('settle') });
  let landed = false;
  let real: HTMLElement | null = null;
  const stop = () => {
    flying.cancel();
    node.remove();
    small.style.visibility = '';
    window.removeEventListener('resize', stop);
    if (real) real.style.visibility = '';
  };
  const swap = () => {
    if (!landed || !real) return;
    const page = real;
    const box = page.getBoundingClientRect();
    stop();
    // A page smaller than the frame is shown at its own size: it goes there instead of jumping.
    if (Math.abs(box.width - end.width) > 2 || Math.abs(box.height - end.height) > 2) {
      page.animate([{ transformOrigin: '0 0', transform: from(end, box) }, { transformOrigin: '0 0', transform: 'none' }], { duration: motionMs('transition'), easing: motionEase('settle') });
    }
  };
  flying.onfinish = () => {
    landed = true;
    small.style.visibility = '';
    if (real) { swap(); return; }
    // Under the frame from here, so a file that is slow to open can say so over it.
    const room = frame.parentElement!;
    const { left, top } = room.getBoundingClientRect();
    Object.assign(node.style, { position: 'absolute', zIndex: '0', left: `${end.left - left}px`, top: `${end.top - top}px` });
    room.prepend(node);
  };
  // The frame changed under it: the page waits for its real picture the plain way.
  window.addEventListener('resize', stop);
  return {
    handOver: (picture) => {
      if (!node.isConnected) return;
      real = picture;
      picture.style.visibility = 'hidden';
      swap();
    },
    now: () => (node.isConnected ? { box: node.getBoundingClientRect(), node } : null),
    stop,
  };
};

/** The dialog has closed: its dark room fades, and the page in view goes back to its small one. Call it while the dialog is still on the page. */
export const shrinkInto = (dialog: HTMLElement, page: LoosePage | null, small: () => HTMLImageElement | null): void => {
  const less = lessMotion();
  leaveGhost(dialog, (copy) => {
    const target = less || !page ? null : small();
    const end = target && pageBox(target);
    const fade = copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: motionMs(end && inSight(end) ? 'transition' : 'tap'), easing: 'ease-out', fill: 'forwards' });
    if (!target || !page || !end || !inSight(end)) return [fade];
    copy.querySelectorAll<HTMLElement>('[data-page-room] img, [data-page-room] canvas').forEach((picture) => { picture.style.visibility = 'hidden'; });
    // The page itself: the dialog it came from is off the screen for good.
    const node = lay(page.node, end);
    copy.after(node);
    target.style.visibility = 'hidden';
    const flying = node.animate(
      [{ transform: from(page.box, end) }, { transform: 'none', boxShadow: '0 0 0 transparent' }],
      { duration: motionMs('move'), easing: motionEase('settle'), fill: 'forwards' },
    );
    flying.finished.catch(() => undefined).then(() => { node.remove(); target.style.visibility = ''; });
    return [fade, flying];
  });
};
