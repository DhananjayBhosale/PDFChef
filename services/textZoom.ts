/**
 * Android's system font size reaches the WebView as text zoom (WebSettings.setTextZoom), and
 * Chrome's own text scaling works the same way: text is drawn larger, but rem and px lengths stay
 * as they are, so no CSS value tells the page. A hidden line with a 100 px font and line-height 1
 * is 100 px tall at normal text and 200 px at 200%. At 110% or more the page gets the same
 * large-text flag as iOS Dynamic Type, so the layouts made for large text apply there too
 * (Android 2.5.0 review, 3 Dec 2026: Split's "Saves" row, Watermark's two sliders and Page
 * Numbers' Horizontal label at 200%). The flag is only added, never taken from iOS.
 * Because rem does not grow here, the zoom itself is marked too (`data-system-text-zoom` and
 * `--system-text-zoom`), for the few rem-sized places that must make room for the larger words.
 */
const PROBE_PX = 100;

/** How much larger than its CSS size text is drawn, from the probe's height. */
export const textZoomOf = (probeHeight: number): number =>
  Number.isFinite(probeHeight) && probeHeight > 0 ? Math.round((probeHeight / PROBE_PX) * 100) / 100 : 1;

/** Returns the cleanup. */
export const followTextZoom = (root: HTMLElement = document.documentElement): (() => void) => {
  if (typeof ResizeObserver === 'undefined') return () => undefined;
  const probe = document.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.textContent = 'A';
  probe.style.cssText = `position:fixed;top:0;left:-9999px;visibility:hidden;pointer-events:none;white-space:nowrap;font-size:${PROBE_PX}px;line-height:1`;
  document.body.append(probe);
  let flagged = false;
  const update = () => {
    const zoom = textZoomOf(probe.getBoundingClientRect().height);
    const large = zoom >= 1.1;
    if (large) {
      root.dataset.systemTextZoom = 'large';
      root.style.setProperty('--system-text-zoom', String(zoom));
    } else {
      delete root.dataset.systemTextZoom;
      root.style.removeProperty('--system-text-zoom');
    }
    if (large && !root.dataset.systemTextScale) {
      root.dataset.systemTextScale = 'large';
      flagged = true;
    } else if (!large && flagged) {
      delete root.dataset.systemTextScale;
      flagged = false;
    }
  };
  update();
  // The font size changes in Android Settings while the app is in the background.
  const observer = new ResizeObserver(update);
  observer.observe(probe);
  document.addEventListener('visibilitychange', update);
  return () => {
    document.removeEventListener('visibilitychange', update);
    observer.disconnect();
    probe.remove();
    delete root.dataset.systemTextZoom;
    root.style.removeProperty('--system-text-zoom');
    if (flagged) delete root.dataset.systemTextScale;
  };
};
