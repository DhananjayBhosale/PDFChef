import React, { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

/** How much larger a page tile or a file row is while it is off the list. A wide row grows less. */
export const LIFT = { tile: 1.05, row: 1.02 } as const;

/** What names the item in the list, for the code that looks for it there: the copy has none of it. */
const NAMES = ['id', 'data-move-key', 'data-page-item', 'data-peek-page', 'data-work-item', 'data-grip', 'data-move', 'data-dragging', 'data-moving', 'data-pressed'];
const unname = (node: Element) => NAMES.forEach((name) => node.removeAttribute(name));

/**
 * A copy of the tile or row exactly as it is drawn: the item itself, inside empty copies of what it
 * sits in up to the tool. Those take no space (`display: contents`), and give it the same style rules.
 */
const copyOf = (item: HTMLElement): HTMLElement => {
  const copy = item.cloneNode(true) as HTMLElement;
  unname(copy);
  copy.querySelectorAll('*').forEach(unname);
  // Its picture is on the screen already: drawn in the same frame, never a blank one first.
  copy.querySelectorAll('img').forEach((image) => { image.decoding = 'sync'; image.loading = 'eager'; image.dataset.drawn = ''; });
  copy.classList.add('tk-lifted');
  let outer = copy;
  for (let around = item.parentElement; around && around !== document.body; around = around.parentElement) {
    const shell = around.cloneNode(false) as HTMLElement;
    unname(shell);
    shell.style.display = 'contents';
    shell.append(outer);
    outer = shell;
    if (around.classList.contains('tk-tool')) break;
  }
  return outer;
};

/** The item under the finger, lifted off the list. `useDragReorder` carries it with `overlayRef`. */
export const LiftedCopy: React.FC<{
  item: HTMLElement;
  size: keyof typeof LIFT;
  style: { top: number; left: number; width: number; height: number };
  overlayRef: (node: HTMLElement | null) => void;
}> = ({ item, size, style, overlayRef }) => {
  const holder = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = holder.current!;
    node.inert = true;
    node.replaceChildren(copyOf(item));
  }, [item]);
  return createPortal(
    <div ref={overlayRef} className="tk-carry" style={{ top: style.top, left: style.left, width: style.width, height: style.height }}>
      <div ref={holder} className="tk-lift" data-lift={size} style={{ '--lift': LIFT[size] } as React.CSSProperties} aria-hidden />
    </div>,
    document.body,
  );
};
