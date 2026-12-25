import { lessMotion, motionEase, motionMs } from '../../lib/motion.ts';
import { inkBoxOf } from '../../services/signatureStamp.ts';
import { inSight, pageBox, type Box } from './previewFlight.ts';

/** What was signed in the dialog is what lands on the page: the ink itself goes there. */
let inTheAir: { node: HTMLImageElement; box: Box; timer: number; stamp: HTMLImageElement | null } | null = null;

/** A page that never shows the stamp (it could not be read) keeps no loose ink. */
const WAIT_MS = 1500;

/** Where the ink is on the screen, inside the pad or the picture the person saw it in. */
const inkOnScreen = (source: HTMLCanvasElement | HTMLImageElement, stamp: string): Box | null => {
  const drawn = source instanceof HTMLCanvasElement;
  const box = drawn ? source.getBoundingClientRect() : pageBox(source);
  if (!box?.width) return null;
  // A saved or uploaded signature is cut to its ink already.
  if (!drawn && source.src === stamp) return box;
  let canvas = source as HTMLCanvasElement;
  if (!drawn) {
    canvas = document.createElement('canvas');
    canvas.width = source.naturalWidth;
    canvas.height = source.naturalHeight;
    canvas.getContext('2d')?.drawImage(source, 0, 0);
  }
  const ink = inkBoxOf(canvas);
  const scale = box.width / canvas.width;
  return ink && { left: box.left + ink.x * scale, top: box.top + ink.y * scale, width: ink.width * scale, height: ink.height * scale };
};

/** The stamp is seen, and the loose ink is gone. */
const drop = () => {
  if (!inTheAir) return;
  window.clearTimeout(inTheAir.timer);
  inTheAir.node.remove();
  if (inTheAir.stamp) inTheAir.stamp.style.visibility = '';
  inTheAir = null;
};

/** Takes the ink off the dialog, just before it closes. */
export const liftSignature = (source: HTMLCanvasElement | HTMLImageElement | null | undefined, stamp: string): void => {
  drop();
  if (!source || lessMotion() || typeof source.animate !== 'function') return;
  const box = inkOnScreen(source, stamp);
  if (!box) return;
  const node = document.createElement('img');
  node.src = stamp;
  node.alt = '';
  node.decoding = 'sync';
  node.dataset.ghost = '';
  node.style.cssText = `position:fixed;z-index:101;left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;max-width:none;transform-origin:0 0`;
  document.body.append(node);
  // The picture of the dialog that closes behind it has no ink any more (lib/ghost.ts).
  source.dataset.lifted = '';
  inTheAir = { node, box, timer: window.setTimeout(drop, WAIT_MS), stamp: null };
};

/** The stamp is on the page: it is first seen when the ink arrives. Call it before the page is painted. */
export const awaitSignature = (stamp: HTMLImageElement | null): void => {
  if (!inTheAir || !stamp) return;
  inTheAir.stamp = stamp;
  stamp.style.visibility = 'hidden';
};

/** The page has settled: the ink goes to its stamp. */
export const landSignature = (): void => {
  if (!inTheAir?.stamp) return;
  const { node, box, stamp } = inTheAir;
  const place = pageBox(stamp);
  if (!place || !inSight(place)) { drop(); return; }
  Object.assign(node.style, { left: `${place.left}px`, top: `${place.top}px`, width: `${place.width}px`, height: `${place.height}px` });
  const landed = () => { if (inTheAir?.node === node) drop(); };
  node.animate([
    { transform: `translate(${box.left - place.left}px, ${box.top - place.top}px) scale(${box.width / place.width}, ${box.height / place.height})` },
    { transform: 'none' },
  ], { duration: motionMs('count'), easing: motionEase('settle') }).finished.then(landed, landed);
};
