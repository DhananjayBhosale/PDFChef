import { lessMotion, motionEase, motionMs } from '../../lib/motion.ts';
import { inSight, type Box } from '../UI/previewFlight.ts';

/** A tool's mark goes from its row on Home to the head of the tool, and back to its row. */
type Mark = HTMLElement | SVGElement;
interface Leaving { path: string; box: Box; copy: Mark; at: number; timer?: number }

let toTool: Leaving | null = null;
let toHome: Leaving | null = null;
/** Where on Home the tool was opened from: a tool can be there twice, under Recent and in the list. */
let openedAt: Box | null = null;

/** The flight now under way: the head it goes to is put on the page again when the tool has loaded. */
let flying: { path: string; until: number } | null = null;

/** A tool that is slow to load keeps its mark on the screen this long. */
const WAIT_MS = 1200;

const markIn = (holder: Element | null | undefined) => holder?.querySelector<Mark>('img, svg') ?? null;

/** The picture itself, without the paper the header sets it on in the dark theme. */
const boxOf = (mark: Mark): Box => {
  const { left, top, width, height } = mark.getBoundingClientRect();
  const pad = parseFloat(getComputedStyle(mark).paddingLeft) || 0;
  return { left: left + pad, top: top + pad, width: width - 2 * pad, height: height - 2 * pad };
};

const leave = (path: string, mark: Mark | null): Leaving | null => {
  if (!mark || lessMotion() || typeof mark.animate !== 'function') return null;
  const box = boxOf(mark);
  if (box.width < 8 || !inSight(box)) return null;
  const copy = mark.cloneNode(true) as Mark;
  copy.dataset.ghost = '';
  copy.setAttribute('aria-hidden', 'true');
  copy.style.cssText = `position:fixed;z-index:60;margin:0;padding:0;background:none;left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;transform-origin:0 0`;
  return { path, box, copy, at: performance.now() };
};

/** The place it flies to stays empty until it is nearly there. */
const keepEmpty = (mark: Mark, ms: number, gone = 0) => {
  mark.animate([{ opacity: 0 }, { opacity: 0, offset: 0.7 }, { opacity: 1 }], { duration: ms }).currentTime = gone;
};

const land = ({ box, copy }: Leaving, mark: Mark, ms: number) => {
  const end = boxOf(mark);
  // The screen it belongs to is still coming in (.chef-enter): where it will be, not where it is.
  const screen = mark.closest('.chef-enter');
  if (screen) end.top -= new DOMMatrixReadOnly(getComputedStyle(screen).transform).m42;
  if (end.width < 8 || !inSight(end)) { copy.remove(); return; }
  if (!copy.isConnected) document.body.append(copy);
  const timing: KeyframeAnimationOptions = { duration: ms, easing: motionEase('settle'), fill: 'forwards' };
  keepEmpty(mark, ms);
  const gone = () => copy.remove();
  copy.animate([{ transform: 'none' }, { transform: `translate(${end.left - box.left}px, ${end.top - box.top}px) scale(${end.width / box.width})` }], timing).finished.then(gone, gone);
};

/** A tool on Home was opened: its mark waits where it is until the tool has a place for it. */
export const markLeavesHome = (event: { currentTarget: Element; button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }, path: string): void => {
  // Opened in another tab or window: this one stays as it is.
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (toTool) { window.clearTimeout(toTool.timer); toTool.copy.remove(); }
  toTool = leave(path, markIn(event.currentTarget));
  if (!toTool) return;
  openedAt = toTool.box;
  document.body.append(toTool.copy);
  toTool.timer = window.setTimeout(() => { toTool?.copy.remove(); toTool = null; }, WAIT_MS);
};

/** The head of a tool is on the page. Returns what to do when it leaves. */
export const markInTool = (head: Element | null, path: string | undefined): (() => void) | undefined => {
  const mark = markIn(head);
  if (!mark || !path) return undefined;
  const arriving = toTool;
  if (arriving) {
    window.clearTimeout(arriving.timer);
    toTool = null;
    const ms = motionMs('sheet');
    flying = arriving.path === path ? { path, until: performance.now() + ms } : null;
    if (flying) land(arriving, mark, ms);
    else arriving.copy.remove();
  } else if (flying?.path === path && flying.until > performance.now()) keepEmpty(mark, motionMs('sheet'), motionMs('sheet') - (flying.until - performance.now()));
  return () => { toHome = leave(path, mark); };
};

/** Home is back: the mark returns to the row it came from. */
export const markComesHome = (home: Element | null): void => {
  const leaving = toHome;
  toHome = null;
  // Set in the same update that brought Home back; anything older was left for another screen.
  if (!leaving || performance.now() - leaving.at > 100) return;
  const from = openedAt ?? leaving.box;
  const far = (mark: Mark) => { const { left, top } = boxOf(mark); return Math.hypot(left - from.left, top - from.top); };
  const marks = [...(home?.querySelectorAll(`[data-tool-mark="${leaving.path}"]`) ?? [])].map(markIn).filter((mark): mark is Mark => Boolean(mark));
  const nearest = marks.sort((a, b) => far(a) - far(b))[0];
  if (nearest) land(leaving, nearest, motionMs('move'));
};
