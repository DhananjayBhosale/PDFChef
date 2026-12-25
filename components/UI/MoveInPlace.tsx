import React from 'react';
import { lessMotion, motionEase, motionMs, moveOffset } from '../../lib/motion';

/**
 * Items of a list or grid move to their new place instead of jumping there.
 *
 * It draws nothing. Put it beside a list whose items carry `data-move-key`: when `order` changes,
 * it reads where the items are just before the page changes and where they are just after, and plays
 * the difference as a transform (FLIP). Positions are read with offsetLeft and offsetTop inside the
 * items' own parent, which no transform and no scroll changes, so a move can start in the middle of
 * another one, and a panel that opens above the list does not count as a move.
 */

interface Place { x: number; y: number; width: number; height: number }
interface Before {
  places: Map<string, Place>;
  /** The item let go in this update, and where the copy under the finger was (viewport). */
  dropped: Dragged | null;
}
export interface Dragged { key: string; left: number; top: number }

interface MoveInPlaceProps {
  /** Holds the items; any ancestor of them will do. */
  within: React.RefObject<HTMLElement | null>;
  /** The items' keys in order. Motion plays only when this changes, or when a dragged item lands. */
  order: string;
  /** The item the person moved: it passes over the others. */
  lead?: string | null;
  /** The item under the finger. Its place in the list follows at once; on release it lands there. */
  dragged?: Dragged | null;
  /** How much larger the copy under the finger is drawn (LiftedCopy.tsx): it lands from that size. */
  lift?: number;
  /** A change that comes with a change of this value plays nothing (a search, another sort order). */
  still?: string;
}

/** More than this many items on the move at once is noise, and layers: they change place at once. */
const MOST_MOVING = 60;

export class MoveInPlace extends React.Component<MoveInPlaceProps> {
  // The project has no React type package, so the inherited field is named here.
  declare props: MoveInPlaceProps;
  private running = new Map<HTMLElement, Animation>();

  private items(): HTMLElement[] {
    return Array.from(this.props.within.current?.querySelectorAll<HTMLElement>('[data-move-key]') ?? []);
  }

  getSnapshotBeforeUpdate(previous: MoveInPlaceProps): Before | null {
    const dropped = previous.dragged && !this.props.dragged ? previous.dragged : null;
    if (previous.order === this.props.order && !dropped) return null;
    if (previous.still !== this.props.still) return null;
    const items = this.items();
    // A list in a closed card (Merge's file order) is nowhere on screen.
    if (!items[0]?.offsetParent) return null;
    const places = new Map<string, Place>();
    for (const node of items) {
      const place = placeOf(node);
      const shift = moveOffset(node);
      places.set(node.dataset.moveKey!, { ...place, x: place.x + shift.x, y: place.y + shift.y });
    }
    return { places, dropped };
  }

  componentDidUpdate(_previous: MoveInPlaceProps, _state: unknown, before: Before | null) {
    // After every layout effect of this commit: Reorder moves focus to the page that moved, which
    // may scroll, and that must go by the page's real place.
    if (before && before.places.size > 0) queueMicrotask(() => this.play(before));
  }

  componentWillUnmount() {
    this.running.forEach((animation) => animation.cancel());
  }

  private play({ places, dropped }: Before) {
    const items = this.items();
    const list = items[0]?.parentElement;
    if (!list) return;
    // Everything is read first and written after, so the page is laid out once.
    const less = lessMotion();
    const time = { move: motionMs('move'), land: motionMs('transition'), enter: motionMs(less ? 'tap' : 'transition') };
    const ease = { settle: motionEase('settle'), enter: motionEase('enter') };
    const box = list.getBoundingClientRect();
    const lead = dropped?.key ?? this.props.lead ?? null;
    const moves: Array<{ node: HTMLElement; x: number; y: number }> = [];
    const entered: HTMLElement[] = [];
    const settled: HTMLElement[] = [];
    for (const node of items) {
      const key = node.dataset.moveKey!;
      const place = placeOf(node);
      const top = box.top + place.y;
      const { height } = place;
      const was = places.get(key);
      if (!was) {
        if (top < window.innerHeight && top + height > 0) entered.push(node);
        continue;
      }
      // A row that is also drawn at another size (Merge at three files) would jump and slide at once.
      const resized = Math.abs(was.height - height) > 8 || Math.abs(was.width - place.width) > 8;
      if (less || resized || this.props.dragged?.key === key) { settled.push(node); continue; }
      let x = was.x - place.x;
      let y = was.y - place.y;
      if (dropped?.key === key) {
        x = dropped.left - (box.left + place.x);
        y = dropped.top - top;
      } else if (top + y > window.innerHeight || top + y + height < 0) {
        // It comes from off the screen: from just past the edge, not from pages away.
        if (top > window.innerHeight || top + height < 0) { settled.push(node); continue; }
        y = (y > 0 ? window.innerHeight : -height) - top;
      }
      if (Math.abs(x) < 1 && Math.abs(y) < 1 && dropped?.key !== key) { settled.push(node); continue; }
      moves.push({ node, x, y });
    }
    if (moves.length > MOST_MOVING) settled.push(...moves.splice(0).map(({ node }) => node));
    settled.forEach((node) => this.settle(node));
    for (const { node, x, y } of moves) {
      const isLead = node.dataset.moveKey === lead;
      const landing = Boolean(dropped) && isLead;
      const from = `translate(${x}px, ${y}px)`;
      this.run(node, [landing ? { transform: `${from} scale(${this.props.lift ?? 1})`, boxShadow: 'var(--elevation-sheet)' } : { transform: from }, { transform: 'none' }], {
        duration: landing ? time.land : time.move,
        easing: ease.settle,
      }, landing ? 'land' : isLead ? 'lead' : 'follow');
    }
    if (entered.length <= MOST_MOVING) {
      for (const node of entered) {
        this.run(node, less ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], {
          duration: time.enter,
          easing: ease.enter,
        }, 'follow');
      }
    }
  }

  private run(node: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions, role: 'lead' | 'land' | 'follow') {
    this.running.get(node)?.cancel();
    if (!node.animate) return;
    const animation = node.animate(frames, timing);
    this.running.set(node, animation);
    // While it moves, the item is drawn over the ones it passes (index.css, [data-moving]).
    node.dataset.moving = role;
    this.markLanding(node.parentElement);
    animation.onfinish = () => { if (this.running.get(node) === animation) this.settle(node); };
  }

  private settle(node: HTMLElement) {
    const animation = this.running.get(node);
    if (!animation) return;
    this.running.delete(node);
    animation.cancel();
    delete node.dataset.moving;
    this.markLanding(node.parentElement);
  }

  /** A list lets the item that lands in it be drawn past its edge, for as long as one does: it may be moved again on its way down, or a second one may land. */
  private markLanding(list: HTMLElement | null) {
    list?.toggleAttribute('data-landing', [...this.running.keys()].some((node) => node.parentElement === list && node.dataset.moving === 'land'));
  }

  render() { return null; }
}

const placeOf = (node: HTMLElement): Place => {
  const parent = node.parentElement!;
  // From the parent's outer edge, whether or not the parent is what offsets are counted from.
  const own = node.offsetParent === parent;
  return {
    x: node.offsetLeft - (own ? -parent.clientLeft : parent.offsetLeft),
    y: node.offsetTop - (own ? -parent.clientTop : parent.offsetTop),
    width: node.offsetWidth,
    height: node.offsetHeight,
  };
};
