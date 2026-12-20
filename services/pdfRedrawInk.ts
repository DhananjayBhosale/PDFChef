/** A screen sample may differ slightly from an exact ink due to anti-aliasing. */
export function nearestInk<T>(sample: string, inks: T[], color: (ink: T) => string | undefined) {
  let best: T | undefined;
  let distance = 64;
  for (const ink of inks) {
    const candidate = color(ink);
    if (!candidate) continue;
    let delta = 0;
    for (const i of [1, 3, 5]) {
      delta += Math.abs(parseInt(sample.slice(i, i + 2), 16) - parseInt(candidate.slice(i, i + 2), 16));
    }
    if (delta < distance) {
      best = ink;
      distance = delta;
    }
  }
  return best;
}

/**
 * The colour a redrawn letter is written in. Colours sampled off the screen are snapped to the
 * colours the removed text really had. When that text had one fill colour, every sampled letter
 * takes it: a letter crossing a grey watermark band was sampled pale and redrawn nearly white
 * ("Previo s Ba ance", round 04 #5). A colour the reader chose (`sampled` false) is kept.
 */
export const redrawInk = (colour: string, removed: string[] | undefined, sampled: boolean | undefined) => {
  if (!sampled) return colour;
  if (removed?.length === 1) return removed[0];
  return nearestInk(colour, removed ?? [], ink => ink) ?? colour;
};
