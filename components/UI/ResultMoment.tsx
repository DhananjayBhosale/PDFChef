import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { lessMotion, motionMs } from '../../lib/motion';
import { cx } from './Primitives';

/**
 * The one moment a finished job gets: the strip's tick draws itself and Compress's size line counts
 * from the old size to the new one. Once per result: the strip is drawn again when it changes place
 * or screen, and a result that has already arrived does not arrive twice.
 */
const arrived = new Map<string, number>();

/** The strip may be placed twice in its first moment (floating, then in the tool's own area). */
const SAME_MOMENT_MS = 100;

const useArrival = (key: string, quiet: boolean): boolean => {
  const [fresh] = useState(() => {
    const first = arrived.get(key);
    return !quiet && (first === undefined || performance.now() - first < SAME_MOMENT_MS);
  });
  useEffect(() => { if (!arrived.has(key)) arrived.set(key, performance.now()); }, [key]);
  return fresh;
};

/**
 * Lucide's circle-check, as two strokes the CSS can draw (index.css, .chef-tick-draw). `quiet` for a
 * result whose save failed or that is locked: nothing to celebrate yet.
 */
export const ResultTick: React.FC<{ id: string; quiet: boolean; className?: string }> = ({ id, quiet, className }) => {
  const fresh = useArrival(`tick:${id}`, quiet);
  return (
    <svg
      aria-hidden
      width={17}
      height={17}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cx(fresh && 'chef-tick-draw', className)}
    >
      <circle cx="12" cy="12" r="10" pathLength={1} transform="rotate(-90 12 12)" />
      <path d="m9 12 2 2 4-4" pathLength={1} />
    </svg>
  );
};

/** Slow at both ends, so the first and the last figure can be read. */
const easeInOut = (x: number) => (x < 0.5 ? 2 * x * x : 1 - (2 - 2 * x) ** 2 / 2);

/** The count starts while the tick's circle closes. */
const COUNT_DELAY_MS = 80;

/**
 * The size line. It holds the final text from the first frame, so the live region says it once and
 * nothing that reads the page sees a passing figure; the running figure is drawn over it from an
 * attribute (index.css, .chef-result-count). A line that wraps, or one whose colours the system
 * chooses (forced colours), shows the final text only.
 */
export const ResultSize: React.FC<{ id: string; quiet: boolean; text: string; at?: (progress: number) => string }> = ({ id, quiet, text, at }) => {
  const fresh = useArrival(`size:${id}`, quiet);
  const line = useRef<HTMLSpanElement>(null);
  const figure = useRef<HTMLSpanElement>(null);
  const atRef = useRef(at);
  useLayoutEffect(() => {
    const box = line.current;
    const node = figure.current;
    const read = atRef.current;
    if (!fresh || !box || !node || !read || lessMotion()) return undefined;
    if (box.firstElementChild!.getClientRects().length > 1 || window.matchMedia('(forced-colors: active)').matches) return undefined;
    const length = motionMs('count');
    let start = 0;
    let frame = 0;
    const show = (shown: string) => { if (node.dataset.count !== shown) node.dataset.count = shown; };
    const end = () => { delete node.dataset.count; delete box.dataset.counting; };
    const step = (now: number) => {
      start ||= now;
      const x = (now - start - COUNT_DELAY_MS) / length;
      if (x >= 1) { end(); return; }
      if (x > 0) show(read(easeInOut(x)));
      frame = requestAnimationFrame(step);
    };
    box.dataset.counting = '';
    show(read(0));
    frame = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(frame); end(); };
  }, [fresh]);
  return (
    <span ref={line} className="chef-result-count">
      <span>{text}</span>
      <span ref={figure} aria-hidden />
    </span>
  );
};
