/** Which page a key, the wheel or a tap asks for, where one page is shown at a time. */

/** The page `key` asks for (0-based), or null when it asks for none. The arrows go the way the pages run. */
export const pageForKey = (key: string, page: number, total: number, rtl: boolean): number | null => {
  const last = Math.max(0, total - 1);
  const step = { ArrowLeft: rtl ? 1 : -1, ArrowRight: rtl ? -1 : 1, PageUp: -1, PageDown: 1 }[key];
  const asked = key === 'Home' ? 0 : key === 'End' ? last : step ? Math.min(last, Math.max(0, page + step)) : page;
  return asked === page ? null : asked;
};

/** The outer share of the frame, on each side, where a tap turns the page. */
const EDGE = 0.25;

/** What a tap at `x`, a share of the frame's width, asks for: the page before, the next one, or 0 for the middle. */
export const stepForTap = (x: number, rtl: boolean): -1 | 0 | 1 => {
  if (x > EDGE && x < 1 - EDGE) return 0;
  return (x >= 1 - EDGE) !== rtl ? 1 : -1;
};

/** A wheel that rests this long has ended its push. */
const REST_MS = 160;
/** How far a push goes before it turns a page. */
const PUSH = 50;
/** A mouse wheel that is kept turning turns pages at this pace. */
const NOTCH_MS = 300;

/**
 * One push of the wheel turns one page, however long a trackpad lets it roll on. A stronger push while
 * it still rolls is a new one, and so is each further notch of a mouse wheel.
 */
export class WheelSteps {
  private gone = 0;
  private spent = false;
  private last = { at: -Infinity, size: 0 };
  private turnedAt = -Infinity;
  private low = Infinity;

  /** `delta` in px, positive towards the next page; `at` in ms. */
  step(delta: number, at: number): -1 | 0 | 1 {
    const size = Math.abs(delta);
    if (!size) return 0;
    const notch = this.spent && size >= 80 && size === this.last.size && at - this.turnedAt >= NOTCH_MS;
    const pushed = this.spent && at - this.turnedAt >= NOTCH_MS && size > this.low * 2 + 10;
    if (at - this.last.at > REST_MS || notch || pushed || Math.sign(delta) * this.gone < 0) {
      this.gone = 0;
      this.spent = false;
    }
    this.last = { at, size };
    this.low = Math.min(this.low, size);
    if (this.spent) return 0;
    this.gone += delta;
    if (Math.abs(this.gone) < PUSH) return 0;
    this.spent = true;
    this.turnedAt = at;
    this.low = size;
    return this.gone > 0 ? 1 : -1;
  }
}
