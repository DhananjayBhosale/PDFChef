/** Names that must stay with the real element: a copy answers to nobody. */
const NAMES = ['id', 'for', 'name', 'role', 'aria-modal', 'aria-label', 'aria-labelledby', 'aria-describedby', 'data-testid'];

/** A copy of what `node` looks like now: typed values, drawn canvases and scroll positions included. */
export const pictureOf = (node: HTMLElement): HTMLElement => {
  const copy = node.cloneNode(true) as HTMLElement;
  const from = [node, ...node.querySelectorAll<HTMLElement>('*')];
  const to = [copy, ...copy.querySelectorAll<HTMLElement>('*')];
  const scrolled: Array<[HTMLElement, number, number]> = [];
  from.forEach((real, index) => {
    const drawn = to[index];
    NAMES.forEach((name) => drawn.removeAttribute(name));
    if (real.scrollTop || real.scrollLeft) scrolled.push([drawn, real.scrollLeft, real.scrollTop]);
    if (real instanceof HTMLInputElement) {
      if (real.type !== 'file') (drawn as HTMLInputElement).value = real.value;
      (drawn as HTMLInputElement).checked = real.checked;
    } else if (real instanceof HTMLTextAreaElement) (drawn as HTMLTextAreaElement).value = real.value;
    else if (real instanceof HTMLSelectElement) (drawn as HTMLSelectElement).selectedIndex = real.selectedIndex;
    else if (real instanceof HTMLCanvasElement && real.width && real.height && !('lifted' in real.dataset)) (drawn as HTMLCanvasElement).getContext('2d')?.drawImage(real, 0, 0);
  });
  copy.dataset.ghost = '';
  copy.inert = true;
  copy.setAttribute('aria-hidden', 'true');
  // Scroll positions hold only once the copy is on the page.
  queueMicrotask(() => queueMicrotask(() => scrolled.forEach(([drawn, left, top]) => { drawn.scrollLeft = left; drawn.scrollTop = top; })));
  return copy;
};

/**
 * What closes leaves the app at once: focus, Back and the next screen wait for nothing. What the eye sees
 * leaves a moment later, as a picture that `play` moves away. Call it while `node` is still on the page,
 * from a layout effect's cleanup.
 */
export const leaveGhost = (node: HTMLElement, play: (copy: HTMLElement) => Animation[]): void => {
  if (typeof node.animate !== 'function' || !node.isConnected) return;
  const copy = pictureOf(node);
  queueMicrotask(() => {
    // React's development double run takes an effect down and up again: nothing has closed.
    if (node.isConnected && !node.hidden) return;
    copy.hidden = false;
    document.body.append(copy);
    const playing = play(copy);
    const gone = () => copy.remove();
    if (!playing.length) { gone(); return; }
    void Promise.all(playing.map((animation) => animation.finished)).then(gone, gone);
    // A page too busy to draw can hold its animations back: the copy never outstays them by much.
    const longest = Math.max(...playing.map((animation) => Number(animation.effect?.getComputedTiming().endTime ?? 0)));
    window.setTimeout(gone, longest + 300);
  });
};
