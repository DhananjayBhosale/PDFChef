import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

/**
 * One place on the screen that a floating message can be drawn into instead (an element slot).
 *
 * A screen registers an element with the slot's ref; a message reads the slot's target and is
 * portalled into it, or floats as before when no element is registered. The most recently
 * registered element wins, so a nested layout can take over from its parent.
 */
export const createElementSlot = () => {
  const listeners = new Set<() => void>();
  let stack: HTMLElement[] = [];

  const emit = () => listeners.forEach((listener) => listener());
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const currentSlot = () => stack[stack.length - 1] ?? null;

  /** The element to render into, or null for the floating default. */
  const useSlotTarget = (): HTMLElement | null => useSyncExternalStore(subscribe, currentSlot, () => null);

  /** A ref callback that registers its element while it is mounted. `enabled = false` leaves the message where it is. */
  const useSlotRef = (enabled = true) => {
    const element = useRef<HTMLElement | null>(null);
    // The element the ref was last given, registered or not.
    const latest = useRef<HTMLElement | null>(null);
    const enabledRef = useRef(enabled);
    enabledRef.current = enabled;
    const release = () => {
      if (!element.current) return;
      const before = currentSlot();
      stack = stack.filter((item) => item !== element.current);
      element.current = null;
      if (before !== currentSlot()) emit();
    };
    const register = (node: HTMLElement) => {
      element.current = node;
      stack = [...stack, node];
      emit();
    };
    useEffect(() => {
      // React's StrictMode (development) unmounts and mounts once more without setting the ref
      // again: register the element again here, or the slot stays empty (an editor's result slot,
      // Image to PDF's foot bar, stayed empty and the strip floated over its Save button).
      if (latest.current && !element.current && enabledRef.current) register(latest.current);
      return release;
    }, []);
    return useCallback((node: HTMLElement | null) => {
      latest.current = node;
      if (node === element.current) return;
      release();
      if (!node || !enabled) return;
      register(node);
    }, [enabled]);
  };

  return { useSlotTarget, useSlotRef };
};
