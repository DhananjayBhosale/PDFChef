import { useLayoutEffect, type RefObject } from 'react';
import { lessMotion, motionEase, motionMs } from '../../lib/motion.ts';
import { inSight, pageBox, paper, type Box } from './previewFlight.ts';

/**
 * A job is one thing from the press to the result: the main button closes into the progress bar, the
 * bar opens into the finished file's card, and the button is there again. Each part tells the next
 * where it was as it leaves the page.
 */
type Part = 'button' | 'bar';
let left: { part: Part; box: DOMRect; at: number; round: string; words: HTMLElement | null } | null = null;

/** React takes one part off and puts the next one on in the same moment; the finished card may be a little later. */
const JUST_NOW_MS = 100;
const RESULT_MS = 700;

const leftBy = (part: Part, within: number) => (left?.part === part && performance.now() - left.at < within && !lessMotion() ? left : null);
const mainButton = (row: HTMLElement) => row.querySelector<HTMLElement>(':scope > .tk-primary, :scope > [data-main-action]');
const barOf = (block: HTMLElement) => block.querySelector<HTMLElement>('.tk-progress-track') ?? block.querySelector<HTMLElement>('.tk-spinner');
const middle = ({ left, width }: Box) => left + width / 2;

/**
 * Accent colour that closes from the button into the bar, or opens from the bar into the button. Only transform
 * and opacity move, so it runs on while the job has the page's own thread.
 */
const cover = (button: Box, bar: Box, round: string, way: 'closes' | 'opens') => {
  const node = document.createElement('div');
  node.dataset.ghost = '';
  node.setAttribute('aria-hidden', 'true');
  node.style.cssText = `position:fixed;z-index:60;left:${button.left}px;top:${button.top}px;width:${button.width}px;height:${button.height}px;border-radius:${round};background:${accent()}`;
  document.body.append(node);
  const asBar = `translate(${middle(bar) - middle(button)}px, ${bar.top + bar.height / 2 - button.top - button.height / 2}px) scale(${bar.width / button.width}, ${bar.height / button.height})`;
  const closes = way === 'closes';
  const timing: KeyframeAnimationOptions = { duration: motionMs(closes ? 'move' : 'lift'), fill: 'forwards' };
  node.animate(closes ? [{ transform: 'none' }, { transform: asBar }] : [{ transform: asBar }, { transform: 'none' }], { ...timing, easing: motionEase('settle') });
  const gone = () => node.remove();
  node.animate([{ opacity: 1 }, { opacity: 1, offset: closes ? 0.5 : 0.7 }, { opacity: 0 }], timing).finished.then(gone, gone);
};

/** The button's words stay where they were and are gone before the bar's own words are there. */
const leaveWords = (words: HTMLElement, { left, top, width, height }: Box) => {
  words.dataset.ghost = '';
  words.setAttribute('aria-hidden', 'true');
  words.inert = true;
  words.style.cssText += `;position:fixed;z-index:61;margin:0;left:${left}px;top:${top}px;width:${width}px;height:${height}px;background:none;border-color:transparent;box-shadow:none`;
  document.body.append(words);
  const gone = () => words.remove();
  words.animate([{ opacity: 1 }, { opacity: 0 }], { duration: motionMs('move') * 0.3, fill: 'forwards' }).finished.then(gone, gone);
};

const accent = () => getComputedStyle(document.documentElement).getPropertyValue('--accent-rest').trim();

/** On the row that holds the main button. */
export const useButtonPart = (row: RefObject<HTMLElement>) => useLayoutEffect(() => {
  const node = row.current;
  if (!node) return undefined;
  const button = mainButton(node);
  const bar = leftBy('bar', JUST_NOW_MS);
  if (button && bar && button.offsetWidth) {
    cover(button.getBoundingClientRect(), bar.box, getComputedStyle(button).borderRadius, 'opens');
    button.animate([{ opacity: 0 }, { opacity: 0, offset: 0.45 }, { opacity: 1, offset: 0.7 }, { opacity: 1 }], { duration: motionMs('lift') });
  }
  return () => {
    const now = mainButton(node);
    if (!now?.offsetWidth) return;
    const copy = now.cloneNode(true) as HTMLElement;
    copy.removeAttribute('id');
    left = { part: 'button', box: now.getBoundingClientRect(), at: performance.now(), round: getComputedStyle(now).borderRadius, words: copy };
  };
}, []);

/** On the progress block. */
export const useBarPart = (block: RefObject<HTMLElement>) => useLayoutEffect(() => {
  const node = block.current;
  if (!node) return undefined;
  const bar = barOf(node);
  const button = leftBy('button', JUST_NOW_MS);
  if (bar && button && bar.offsetWidth) {
    cover(button.box, bar.getBoundingClientRect(), button.round, 'closes');
    if (button.words) leaveWords(button.words, button.box);
    node.firstElementChild?.animate([{ opacity: 0 }, { opacity: 0, offset: 0.35 }, { opacity: 1 }], { duration: motionMs('move') });
  }
  return () => {
    const now = barOf(node);
    if (now?.offsetWidth) left = { part: 'bar', box: now.getBoundingClientRect(), at: performance.now(), round: '', words: null };
  };
}, []);

/** At most this many pages come together: more is a flurry, and the first few already say it. */
const MOST_PAGES = 6;

/** Many files have become one (Merge): their first pages slide into one pile, which goes into the finished file's card. */
const gather = (card: HTMLElement) => {
  const pages = [...document.querySelectorAll<HTMLImageElement>('[data-gathers] img')]
    .map((image) => ({ image, box: pageBox(image) }))
    .filter((page) => page.box && inSight(page.box))
    .slice(0, MOST_PAGES);
  if (pages.length < 2) return;
  const place = card.getBoundingClientRect();
  const tick = (card.querySelector('.chef-result-tick') ?? card).getBoundingClientRect();
  const into = { x: tick.left + Math.min(tick.width, 24) / 2, y: tick.top + tick.height / 2 };
  const size = pages[0].box!;
  const pile = { x: Math.max(into.x, size.width * 0.7), y: Math.max(place.top - size.height * 0.45, size.height * 0.6) };
  const middle = (pages.length - 1) / 2;
  // The first file ends on top, as it is the first in the merged one.
  [...pages.entries()].reverse().forEach(([index, { image, box }]) => {
    const { left, top, width, height } = box!;
    const node = paper(image, box!);
    node.style.transformOrigin = '50% 50%';
    document.body.append(node);
    const to = (at: { x: number; y: number }, more: string) => `translate(${at.x - left - width / 2}px, ${at.y - top - height / 2}px) ${more}`;
    const turn = `rotate(${(index - middle) * 2.5}deg)`;
    const together = to({ x: pile.x + index * 2, y: pile.y + index * 2 }, turn);
    const going = node.animate([
      { transform: 'none', easing: motionEase('settle') },
      { transform: together, offset: 0.62 },
      { transform: together, offset: 0.7, easing: 'ease-in' },
      { transform: to(into, `${turn} scale(0.3)`), opacity: 1, offset: 0.97 },
      { transform: to(into, `${turn} scale(0.25)`), opacity: 0 },
    ], { duration: motionMs('page'), delay: index * 25, fill: 'both' });
    const gone = () => node.remove();
    going.finished.then(gone, gone);
  });
};

/** On the finished file's card, where the tool has a place for it. */
export const useResultPart = (strip: RefObject<HTMLElement>, id: string) => useLayoutEffect(() => {
  const face = strip.current;
  const card = face?.firstElementChild as HTMLElement | null | undefined;
  const bar = leftBy('bar', RESULT_MS);
  if (!face || !card || !bar || !('resultSlotted' in face.dataset)) return;
  left = null;
  const box = card.getBoundingClientRect();
  if (!box.width) return;
  gather(card);
  // It opens itself; the plain entrance would fade it meanwhile.
  face.style.animation = 'none';
  const line = box.height - Math.max(3, bar.box.height);
  const ends = [box.right - bar.box.right, bar.box.left - box.left].map((end) => Math.max(0, end));
  const duration = motionMs('sheet');
  // Still a thin line while it crosses the sentence, it opens only where the card belongs.
  card.animate([
    { transform: `translateY(${bar.box.bottom - box.bottom}px)`, clipPath: `inset(${line}px ${ends[0]}px 0 ${ends[1]}px round 5px)`, backgroundColor: accent(), easing: 'ease-in-out' },
    { transform: 'none', clipPath: `inset(${line}px 0 0 0 round 5px)`, backgroundColor: accent(), offset: 0.35, easing: motionEase('settle') },
    { transform: 'none', clipPath: `inset(0 round ${getComputedStyle(card).borderRadius})` },
  ], { duration });
  [...card.children].forEach((part) => part.animate([{ opacity: 0 }, { opacity: 0, offset: 0.45 }, { opacity: 1, offset: 0.8 }, { opacity: 1 }], { duration }));
}, [id]);
