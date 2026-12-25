import React, { useState, useRef, useCallback, useEffect } from 'react';
import { moveOffset } from '../lib/motion.ts';
import { dropNextClick } from '../lib/pointer.ts';

/** How long a finger rests on an item before it lifts. A swipe leaves before this, and scrolls. */
export const HOLD_MS = 300;
/** A resting finger is never quite still: this far, in px, is still resting. */
const HOLD_SLOP = 10;
/** A mouse needs no hold. This far with the button down is a drag; less is a click. */
const MOUSE_SLOP = 5;
/** A press let go sooner than this, on the spot, is a slow tap and still does what a tap does. */
const SLOW_TAP_MS = 500;
/** Near an edge of the list a drag scrolls it: from this far in, up to this many px per 60 Hz frame. */
const EDGE_ZONE = 100;
const EDGE_SPEED = 30;

/**
 * How fast a held drag scrolls the list, in px per 60 Hz frame. A page picked up inside the edge
 * zone does not set the list off by itself: until the finger has left the zone once, the zone starts
 * just past the point where the page was picked up.
 */
export const edgeSpeed = (y: number, top: number, bottom: number, liftY: number, free: { up: boolean; down: boolean }): number => {
  const up = free.up ? top + EDGE_ZONE : Math.min(top + EDGE_ZONE, liftY - HOLD_SLOP);
  const down = free.down ? bottom - EDGE_ZONE : Math.max(bottom - EDGE_ZONE, liftY + HOLD_SLOP);
  if (y < up) return (-EDGE_SPEED * (up - y)) / Math.max(24, up - top);
  if (y > down) return (EDGE_SPEED * (y - down)) / Math.max(24, bottom - down);
  return 0;
};

/** The item under the finger and where its copy is drawn (viewport). The same object for a whole drag. */
export interface DraggedItem { key: string; left: number; top: number; node: HTMLElement }

/** A press that may become a drag. */
interface Press {
  id: string;
  pointerId: number | undefined;
  mouse: boolean;
  startX: number;
  startY: number;
  /** Where a finger that wavers is now: the item is picked up there, so it does not jump. */
  x: number;
  y: number;
  at: number;
  /** Since when the finger rests, by the screen's own clock (`timeStamp`), which a busy page does not hold up. */
  since: number;
  timer: number;
}

interface Slot {
  top: number;
  bottom: number;
  left: number;
  centerX: number;
  centerY: number;
  /** Another item sits beside this one, as in a grid of thumbnails. */
  sharesRow: boolean;
}

interface UseDragReorderOptions<T> {
  items: T[];
  onReorder: (newItems: T[]) => void;
  keyExtractor: (item: T) => string;
  /**
   * The element that actually scrolls the list. Omit it and the page scrolls,
   * which is what Merge and Reorder do. Image to PDF lays its pages out inside
   * a bounded canvas, so the page never moves and its own scroller has to be
   * the one that drives auto-scroll and slot geometry.
   */
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
  /**
   * Called once when the finger lifts, with the order the drag left behind.
   * `onReorder` fires on every step of a drag; Reorder Pages keeps one undo
   * step per drag, so it records history here instead.
   */
  onDragEnd?: (items: T[]) => void;
  /** The item has left the list under a held finger or a mouse (`holdHandlers`), before it moves. */
  onLift?: (id: string) => void;
  /** That item was let go. Not called for a slow tap, which stays a tap. */
  onHoldEnd?: (id: string) => void;
  /** Nothing can be picked up, and a drag in progress ends where it is (a job has started). */
  disabled?: boolean;
}

export function useDragReorder<T>({
  items,
  onReorder,
  keyExtractor,
  scrollContainerRef,
  onDragEnd,
  onLift,
  onHoldEnd,
  disabled = false,
}: UseDragReorderOptions<T>) {
  // State
  const [activeId, setActiveId] = useState<string | null>(null);
  const [overlayStyle, setOverlayStyle] = useState({ top: 0, left: 0, width: 0, height: 0 });
  // Refs
  const itemRefs = useRef<Map<string, HTMLElement>>(new Map());
  /**
   * The native pointermove listener is installed once, on pointer down, so it
   * keeps the closure from the render that started the drag. Everything that
   * changes during a drag is therefore read from a ref, not from that closure:
   * `setActiveId` had not committed yet when the listener was installed, so the
   * reorder guard saw null and returned on every move of the first drag.
   */
  const draggedIdRef = useRef<string | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;
  const onDragEndRef = useRef(onDragEnd);
  onDragEndRef.current = onDragEnd;
  const onLiftRef = useRef(onLift);
  onLiftRef.current = onLift;
  const onHoldEndRef = useRef(onHoldEnd);
  onHoldEndRef.current = onHoldEnd;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const keyExtractorRef = useRef(keyExtractor);
  keyExtractorRef.current = keyExtractor;
  /** A reorder moved the nodes, so the frozen slots describe the old order. */
  const needsRemeasureRef = useRef(false);
  const slotsRef = useRef<Slot[]>([]);
  /**
   * A grid of tiles (Reorder Pages, Image to PDF): the centre of each place in the grid, in order
   * and in content space, read once when the drag starts. The places do not move while the items
   * trade them, so the drop needs no re-measuring. Null for a one-column list.
   */
  const placesRef = useRef<{ x: number; y: number }[] | null>(null);
  /** From the finger to the centre of the dragged tile as drawn under it. */
  const centreShiftRef = useRef({ x: 0, y: 0 });
  const scrollIntervalRef = useRef<number | null>(null);
  const pointerRef = useRef<{ x: number, y: number } | null>(null);
  const isDraggingRef = useRef(false);
  /** The pointer that drags. A second finger neither moves the item nor drops it. */
  const pointerIdRef = useRef<number | undefined>(undefined);
  /**
   * The copy under the finger is moved by writing its transform, not by rendering: a render per move
   * redrew every tile of a long file. `lifted` tells MoveInPlace where the copy was when it was let go.
   */
  const overlayNodeRef = useRef<HTMLElement | null>(null);
  const liftedRef = useRef<DraggedItem | null>(null);
  const liftRef = useRef({ x: 0, y: 0, left: 0, top: 0 });
  const freeRef = useRef({ up: true, down: true });
  /** The order the drag started from, which Escape puts back. */
  const startItemsRef = useRef<T[]>([]);
  const pressRef = useRef<Press | null>(null);
  /** `ripe`: when its finger had rested long enough, by the screen's own clock. */
  const heldRef = useRef<{ id: string; at: number; ripe: number; moved: boolean } | null>(null);
  const guardedRef = useRef(new WeakSet<HTMLElement>());
  const moveHandlerRef = useRef<((event: PointerEvent) => void) | null>(null);
  const upHandlerRef = useRef<((event: PointerEvent) => void) | null>(null);
  const keyHandlerRef = useRef<((event: KeyboardEvent) => void) | null>(null);

  const getScroller = useCallback((): HTMLElement | null => scrollContainerRef?.current ?? null, [scrollContainerRef]);

  /**
   * Viewport coordinates converted into the scroller's own content space, so a
   * slot recorded before the scroll still describes the same content after it.
   */
  const toContentSpace = useCallback((clientX: number, clientY: number) => {
    const scroller = getScroller();
    if (!scroller) {
      return { x: clientX + window.scrollX, y: clientY + window.scrollY };
    }
    const bounds = scroller.getBoundingClientRect();
    return {
      x: clientX - bounds.left + scroller.scrollLeft,
      y: clientY - bounds.top + scroller.scrollTop,
    };
  }, [getScroller]);

  /** The item's own place: a neighbour still sliding into it (MoveInPlace) is measured as arrived. */
  const restingRect = (node: HTMLElement) => {
    const { left, right, top, bottom, width, height } = node.getBoundingClientRect();
    const { x, y } = moveOffset(node);
    return { left: left - x, right: right - x, top: top - y, bottom: bottom - y, width, height };
  };

  /**
   * Once an item is lifted its finger drags it, so the browser must not start to scroll with the same
   * finger. It decides that from the listeners an element has when the finger lands: this one is there
   * from the start, and does nothing until there is a drag.
   */
  const holdScroll = useCallback((event: TouchEvent) => {
    if (isDraggingRef.current && event.cancelable) event.preventDefault();
  }, []);

  // Helper to register refs
  const registerItem = useCallback((id: string, node: HTMLElement | null) => {
    if (!node) { itemRefs.current.delete(id); return; }
    itemRefs.current.set(id, node);
    if (guardedRef.current.has(node)) return;
    guardedRef.current.add(node);
    node.addEventListener?.('touchmove', holdScroll, { passive: false });
  }, [holdScroll]);

  const placeOverlay = () => {
    const pointer = pointerRef.current;
    const lifted = liftedRef.current;
    if (!pointer || !lifted) return;
    const { x, y, left, top } = liftRef.current;
    lifted.left = left + pointer.x - x;
    lifted.top = top + pointer.y - y;
    const node = overlayNodeRef.current;
    if (node) node.style.transform = `translate3d(${pointer.x - x}px, ${pointer.y - y}px, 0)`;
  };

  /** Goes on the copy, which is drawn at `overlayStyle` and carried from there. */
  const overlayRef = useCallback((node: HTMLElement | null) => {
    overlayNodeRef.current = node;
    placeOverlay();
  }, []);

  // --- CORE LOGIC ---

  /**
   * In a grid the dragged tile takes the place whose centre is nearest the centre of the tile under
   * the finger (research r1, H2-01): drop it on page 1 and it becomes page 1, wherever on the tile
   * the grip is. The finger alone landed one row off when the grip sat in a tile's corner.
   */
  const nearestPlace = (places: { x: number; y: number }[], x: number, y: number) => {
    let best = 0;
    let bestDistance = Infinity;
    places.forEach((place, index) => {
      const distance = (place.x - x) ** 2 + (place.y - y) ** 2;
      if (distance < bestDistance) { bestDistance = distance; best = index; }
    });
    return best;
  };

  const calculateTargetIndex = (docX: number, docY: number): number => {
    const slots = slotsRef.current;
    if (slots.length === 0) return 0;

    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];

      if (s.sharesRow) {
        // A grid: above the row, or left of a tile's midpoint, lands before that tile.
        if (docY < s.top) return i;
        if (docY <= s.bottom && docX < s.centerX) return i;
      } else if (docY < s.centerY) {
        // A one-column list: the item passes a row once the finger passes that
        // row's midpoint, the same going up as going down, wherever the grip is.
        return i;
      }
    }

    return slots.length;
  };

  const performReorder = useCallback((clientX: number, clientY: number) => {
    const draggedId = draggedIdRef.current;
    if (!isDraggingRef.current || !draggedId) return;

    const places = placesRef.current;
    const { x: docX, y: docY } = places
      ? toContentSpace(clientX + centreShiftRef.current.x, clientY + centreShiftRef.current.y)
      : toContentSpace(clientX, clientY);

    // The live list, not the one this drag started with: a multi-position drag
    // reorders as it goes, and each further move works from the new order.
    const currentItems = itemsRef.current;
    const key = keyExtractorRef.current;

    const fromIndex = currentItems.findIndex(item => key(item) === draggedId);
    if (fromIndex === -1) return;

    // A grid moves the tile into the place it is over (before that tile going back, after it going
    // forward); a list moves it past each row's middle.
    const targetIndex = places && places.length === currentItems.length
      ? nearestPlace(places, docX, docY)
      : calculateTargetIndex(docX, docY);

    if (targetIndex !== fromIndex && targetIndex <= currentItems.length) {
      const newItems = [...currentItems];
      const [moved] = newItems.splice(fromIndex, 1);
      newItems.splice(targetIndex, 0, moved);
      needsRemeasureRef.current = true;
      // The next move, or the lift, can arrive before React renders this
      // order, so it is the live list from here on.
      itemsRef.current = newItems;
      onReorderRef.current(newItems);
    }
  }, [toContentSpace]);

  /** Re-reads every slot in content space. Cheap enough to run while scrolling. */
  const measureSlots = useCallback((draggedId: string) => {
    const slots: Slot[] = [];
    itemsRef.current.forEach(item => {
      const itemId = keyExtractorRef.current(item);
      if (itemId === draggedId) return; // No slot for the dragged item itself.

      const node = itemRefs.current.get(itemId);
      if (!node) return;
      const r = restingRect(node);
      const topLeft = toContentSpace(r.left, r.top);
      const bottomRight = toContentSpace(r.right, r.bottom);
      slots.push({
        top: topLeft.y,
        bottom: bottomRight.y,
        left: topLeft.x,
        centerX: topLeft.x + r.width / 2,
        centerY: topLeft.y + r.height / 2,
        sharesRow: false,
      });
    });

    // Sort visually so linear index mapping matches visual flow.
    const sameRow = (a: Slot, b: Slot) => Math.abs(a.top - b.top) <= 10;
    slots.sort((a, b) => {
      if (!sameRow(a, b)) return a.top - b.top;
      return a.left - b.left;
    });
    for (const slot of slots) slot.sharesRow = slots.some(other => other !== slot && sameRow(other, slot));

    slotsRef.current = slots;
    needsRemeasureRef.current = false;
  }, [toContentSpace]);

  const handlePointerMove = useCallback((e: PointerEvent) => {
    const draggedId = draggedIdRef.current;
    if (!isDraggingRef.current || !draggedId) return;
    if (pointerIdRef.current !== undefined && e.pointerId !== pointerIdRef.current) return;
    // The button came up where the page could not see it (another window took the mouse).
    if (e.pointerType === 'mouse' && e.buttons === 0) { endDrag(); return; }
    const held = heldRef.current;
    if (held && !held.moved && Math.hypot(e.clientX - liftRef.current.x, e.clientY - liftRef.current.y) > HOLD_SLOP) {
      // The finger had set out before the hold was over, and a busy phone says so only now: it scrolls,
      // and the item lies down again as if it had never been touched.
      if (e.timeStamp < held.ripe) { held.at = Infinity; endDrag(); return; }
      held.moved = true;
    }
    pointerRef.current = { x: e.clientX, y: e.clientY };
    placeOverlay();
    // The previous move reordered the list, and the browser has painted it
    // since, so re-read the slots before deciding where this move lands.
    if (needsRemeasureRef.current && !placesRef.current) measureSlots(draggedId);
    performReorder(e.clientX, e.clientY);
  }, [measureSlots, performReorder]);

  /** The item is let go where it is. */
  const endDrag = () => {
    const wasDragging = isDraggingRef.current;
    const held = heldRef.current;
    isDraggingRef.current = false;
    heldRef.current = null;
    stopAutoScroll();
    draggedIdRef.current = null;
    pointerIdRef.current = undefined;
    needsRemeasureRef.current = false;
    setActiveId(null);
    slotsRef.current = [];
    placesRef.current = null;
    pointerRef.current = null;

    if (moveHandlerRef.current) window.removeEventListener('pointermove', moveHandlerRef.current);
    if (upHandlerRef.current) {
      window.removeEventListener('pointerup', upHandlerRef.current);
      window.removeEventListener('pointercancel', upHandlerRef.current);
    }
    if (keyHandlerRef.current) window.removeEventListener('keydown', keyHandlerRef.current, true);
    moveHandlerRef.current = null;
    upHandlerRef.current = null;
    keyHandlerRef.current = null;

    if (held) {
      window.removeEventListener('contextmenu', noMenu, true);
      delete document.documentElement.dataset.chefDragging;
      if (held.moved || Date.now() - held.at >= SLOW_TAP_MS) {
        dropNextClick();
        onHoldEndRef.current?.(held.id);
      }
    }
    if (wasDragging) onDragEndRef.current?.(itemsRef.current);
  };

  const handlePointerUp = useCallback((e?: PointerEvent) => {
    if (pointerIdRef.current !== undefined && e && e.pointerId !== pointerIdRef.current) return;
    endDrag();
  }, []);

  /** Escape puts the item back where the drag found it. */
  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !isDraggingRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    if (heldRef.current) heldRef.current.moved = true;
    if (itemsRef.current !== startItemsRef.current) {
      itemsRef.current = startItemsRef.current;
      onReorderRef.current(startItemsRef.current);
    }
    endDrag();
  }, []);

  /** Lifts the item: from here on the pointer carries it. */
  const beginDrag = (id: string, x: number, y: number, pointerId: number | undefined) => {
    const el = itemRefs.current.get(id);
    if (!el || isDraggingRef.current) return false;

    const rect = el.getBoundingClientRect();

    // Capture Drag Start. The ref is set before the listener is installed, so
    // the very first pointermove already knows what is being dragged.
    isDraggingRef.current = true;
    draggedIdRef.current = id;
    pointerIdRef.current = pointerId;
    startItemsRef.current = itemsRef.current;
    needsRemeasureRef.current = false;
    liftRef.current = { x, y, left: rect.left, top: rect.top };
    liftedRef.current = { key: id, left: rect.left, top: rect.top, node: el };
    pointerRef.current = { x, y };
    setActiveId(id);
    setOverlayStyle({
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height
    });

    measureSlots(id);
    centreShiftRef.current = { x: rect.left + rect.width / 2 - x, y: rect.top + rect.height / 2 - y };
    // Every item's place, the dragged one included, in the list's own order (so right-to-left needs
    // nothing more). A grid is two places on one row.
    const places = itemsRef.current.map((item) => {
      const node = itemRefs.current.get(keyExtractorRef.current(item));
      if (!node) return null;
      const r = restingRect(node);
      return { ...toContentSpace(r.left + r.width / 2, r.top + r.height / 2), top: r.top };
    });
    const complete = places.every(Boolean) ? (places as { x: number; y: number; top: number }[]) : [];
    const isGrid = complete.some((place, index) => complete.some((other, j) => j !== index && Math.abs(other.top - place.top) <= 10));
    placesRef.current = isGrid ? complete.map(({ x: cx, y: cy }) => ({ x: cx, y: cy })) : null;

    // Attach Listeners. Held in refs so the exact same function is removed,
    // whichever render produced it.
    moveHandlerRef.current = handlePointerMove;
    upHandlerRef.current = handlePointerUp;
    keyHandlerRef.current = handleKeyDown;
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    window.addEventListener('keydown', handleKeyDown, true);

    const { top, bottom } = scrollEdges();
    freeRef.current = { up: y >= top + EDGE_ZONE, down: y <= bottom - EDGE_ZONE };
    startAutoScroll(id);
    return true;
  };

  /** The handle: the item is carried from the first touch. */
  const handlePointerDown = useCallback((e: React.PointerEvent | React.MouseEvent, id: string) => {
    // Only left click
    if ('button' in e && e.button !== 0) return;

    e.preventDefault();
    e.stopPropagation();
    if (disabledRef.current) return;
    beginDrag(id, e.clientX, e.clientY, (e as React.PointerEvent).pointerId);
  }, [measureSlots, handlePointerMove, handlePointerUp, handleKeyDown, toContentSpace]);

  // --- HOLD TO MOVE ---

  /**
   * The item itself, held anywhere that is not a button of its own. A finger (or pen) rests on it for
   * a moment and it lifts; one that moves first is scrolling, and one that leaves first is a tap. A
   * mouse has a wheel for scrolling, so there the drag starts as soon as the pointer moves.
   */
  const handleHold = useCallback((e: React.PointerEvent, id: string) => {
    // A second finger is a pinch, never a hold.
    if (pressRef.current || isDraggingRef.current || e.isPrimary === false) { dropPress(); return; }
    if (e.button !== 0 || disabledRef.current) return;
    const control = (e.target as Element).closest?.('button, a, input, select, textarea, [role="slider"]');
    if (control && e.currentTarget.contains(control) && !control.hasAttribute('data-hold')) return;

    const mouse = e.pointerType === 'mouse';
    const press: Press = { id, pointerId: e.pointerId, mouse, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, at: Date.now(), since: e.timeStamp, timer: 0 };
    pressRef.current = press;
    if (!mouse) countHold(press);
    window.addEventListener('pointermove', pressMoved);
    window.addEventListener('pointerup', pressEnded);
    window.addEventListener('pointercancel', pressEnded);
    window.addEventListener('pointerdown', dropPress, true);
    window.addEventListener('scroll', pressScrolled, true);
    // A long press would open the browser's own menu for the picture, or start selecting text.
    if (!mouse) window.addEventListener('contextmenu', noMenu, true);
  }, []);

  /**
   * Lifts the item once the finger has rested long enough. On a busy phone the timer can come before a
   * move that has already happened; moves and scrolls are handed over ahead of the next frame, so the
   * lift waits for that.
   */
  const countHold = useCallback((press: Press) => {
    window.clearTimeout(press.timer);
    const timer = window.setTimeout(() => requestAnimationFrame(() => {
      if (pressRef.current === press && press.timer === timer) liftHeld();
    }), HOLD_MS);
    press.timer = timer;
  }, []);

  const dropPress = useCallback(() => {
    const press = pressRef.current;
    if (!press) return;
    pressRef.current = null;
    window.clearTimeout(press.timer);
    window.removeEventListener('pointermove', pressMoved);
    window.removeEventListener('pointerup', pressEnded);
    window.removeEventListener('pointercancel', pressEnded);
    window.removeEventListener('pointerdown', dropPress, true);
    window.removeEventListener('scroll', pressScrolled, true);
    window.removeEventListener('contextmenu', noMenu, true);
  }, []);

  const liftHeld = useCallback(() => {
    const press = pressRef.current;
    if (!press) return;
    dropPress();
    if (disabledRef.current || !beginDrag(press.id, press.x, press.y, press.pointerId)) return;
    heldRef.current = { id: press.id, at: press.at, ripe: press.since + HOLD_MS, moved: press.mouse };
    if (!press.mouse) window.addEventListener('contextmenu', noMenu, true);
    document.documentElement.dataset.chefDragging = '';
    onLiftRef.current?.(press.id);
  }, [dropPress]);

  const pressMoved = useCallback((e: PointerEvent) => {
    const press = pressRef.current;
    if (!press || e.pointerId !== press.pointerId) return;
    if (press.mouse && e.buttons === 0) { dropPress(); return; }
    if (Math.hypot(e.clientX - press.startX, e.clientY - press.startY) <= (press.mouse ? MOUSE_SLOP : HOLD_SLOP)) {
      if (!press.mouse) { press.x = e.clientX; press.y = e.clientY; }
      return;
    }
    // A finger that rested its time and set out before a busy phone could lift the item still carries it.
    if (!press.mouse && !(e.timeStamp - press.since >= HOLD_MS)) { dropPress(); return; }
    liftHeld();
    handlePointerMove(e);
  }, [dropPress, handlePointerMove, liftHeld]);

  const pressEnded = useCallback((e: PointerEvent) => {
    if (e.pointerId === pressRef.current?.pointerId) dropPress();
  }, [dropPress]);

  /** The list is still rolling from the swipe before: the hold counts from when it stops. */
  const pressScrolled = useCallback((e: Event) => {
    const press = pressRef.current;
    if (!press || press.mouse) return;
    press.since = Math.max(press.since, e.timeStamp);
    countHold(press);
  }, [countHold]);

  // A job starts, or the screen goes away, with an item in the hand.
  useEffect(() => {
    if (!disabled) return;
    dropPress();
    if (isDraggingRef.current) endDrag();
  }, [disabled, dropPress]);
  useEffect(() => () => {
    dropPress();
    if (!isDraggingRef.current) return;
    onDragEndRef.current = undefined;
    onHoldEndRef.current = undefined;
    endDrag();
  }, [dropPress]);

  // --- AUTO SCROLL ---

  /** The edges that matter are the scroller's own edges, not the window's. */
  const scrollEdges = () => {
    const bounds = getScroller()?.getBoundingClientRect();
    return bounds ? { top: bounds.top, bottom: bounds.bottom } : { top: 0, bottom: window.innerHeight };
  };

  const startAutoScroll = (draggedId: string) => {
    if (scrollIntervalRef.current) return;
    let last: number | undefined;

    const scrollLoop = (now?: number) => {
      if (!pointerRef.current || !isDraggingRef.current) return;

      const { x, y } = pointerRef.current;
      const scroller = getScroller();
      const { top, bottom } = scrollEdges();
      const free = freeRef.current;
      if (y >= top + EDGE_ZONE) free.up = true;
      if (y <= bottom - EDGE_ZONE) free.down = true;
      const speed = edgeSpeed(y, top, bottom, liftRef.current.y, free);

      // The same speed on a 60 Hz and a 120 Hz screen.
      const frames = now === undefined || last === undefined ? 1 : Math.min(3, (now - last) / (1000 / 60));
      last = now;
      if (speed !== 0) {
        if (scroller) scroller.scrollBy(0, speed * frames);
        else window.scrollBy(0, speed * frames);
        // Content moved under the pointer, so the frozen slots are stale. A grid's places are kept
        // in content space, where nothing moved.
        if (!placesRef.current) measureSlots(draggedIdRef.current ?? draggedId);
        performReorder(x, y);
      }

      scrollIntervalRef.current = requestAnimationFrame(scrollLoop);
    };

    scrollIntervalRef.current = requestAnimationFrame(scrollLoop);
  };

  const stopAutoScroll = () => {
    if (scrollIntervalRef.current) cancelAnimationFrame(scrollIntervalRef.current);
    scrollIntervalRef.current = null;
  };

  return {
    activeId,
    /** The handle: drags at once. */
    dragHandlers: { onPointerDown: handlePointerDown },
    /** The whole item: held with a finger, or moved with a mouse. */
    holdHandlers: { onPointerDown: handleHold },
    registerItem,
    /** Where the copy under the finger is first drawn; `overlayRef` carries it from there. */
    overlayStyle,
    overlayRef,
    dragged: activeId ? liftedRef.current : null,
  };
}

const noMenu = (event: Event) => event.preventDefault();
