import React, { useLayoutEffect, useRef } from 'react';
import { leaveGhost } from '../../lib/ghost';
import { lessMotion, motionEase, motionMs } from '../../lib/motion';
import { followPull } from '../../lib/pointer';

/** What closes takes about two thirds of the time it took to open. */
const exitMs = () => motionMs('sheet') * 0.65;
/** `flex-end` reads back as `flow-end` in Chrome 159. */
const atFoot = (room: HTMLElement) => getComputedStyle(room).alignItems.endsWith('end');

/** A sheet at the foot of the screen goes back down; one in the middle steps back and fades. The page brightens as it goes, unless the next sheet is open already. */
const sheetLeaves = (room: HTMLElement): Animation[] => {
  const sheet = room.firstElementChild as HTMLElement;
  const next = document.querySelector('.chef-scrim:not([data-ghost])');
  if (next) room.style.setProperty('--surface-scrim', 'transparent');
  const less = lessMotion();
  const timing: KeyframeAnimationOptions = { duration: less ? motionMs('tap') : exitMs(), easing: less ? 'linear' : motionEase('enter'), fill: 'forwards' };
  const away = less ? { opacity: 0 } : atFoot(room) ? { transform: 'translateY(105%)' } : { opacity: 0, transform: 'translateY(10px) scale(0.985)' };
  return [sheet.animate([{}, away], timing), room.animate([{}, { opacity: 0 }], { ...timing, easing: 'ease-out', pseudoElement: '::before' })];
};

/** A setting's card steps back the way it came. */
export const cardLeaves = (room: HTMLElement): Animation[] => {
  const card = room.firstElementChild as HTMLElement;
  const pulled = card.style.transform !== '';
  const away = lessMotion() ? { opacity: 0 } : { opacity: 0, transform: pulled ? 'translateY(105%)' : 'translateY(6px) scale(0.985)' };
  return [card.animate([{}, away], { duration: pulled ? exitMs() : motionMs('tap'), easing: 'ease-out', fill: 'forwards' })];
};

/** Goes last inside a sheet's room (its scrim): lets a finger pull the sheet, and shows it leaving once React has taken it off the page. */
export const SheetLeaves: React.FC = () => {
  const own = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const room = own.current?.parentElement;
    const scroller = room?.querySelector<HTMLElement>('.chef-scroller');
    // Whether the finger scrolls the middle of the sheet or pulls the sheet itself: the browser asks before the touch.
    const measure = () => scroller?.toggleAttribute('data-fits', scroller.scrollHeight <= scroller.clientHeight + 1);
    const observer = scroller && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (scroller) for (const node of [scroller, ...scroller.children]) observer?.observe(node);
    return () => {
      observer?.disconnect();
      if (room) leaveGhost(room, sheetLeaves);
    };
  }, []);
  return <span ref={own} hidden />;
};

/** These take the finger for themselves. */
const HOLDS = 'input, textarea, select, canvas, [role="slider"], [contenteditable="true"]';

/** On a phone a finger pulls the sheet down to close it. Let go early, or when it may not close yet, it comes back. */
export const pullToClose = (event: React.PointerEvent<HTMLElement>, sheet: HTMLElement | null, close: () => void) => {
  const room = sheet?.parentElement;
  if (!sheet || !room || !event.isPrimary || event.pointerType === 'mouse' || !atFoot(room)) return;
  const target = event.target as Element;
  const scroller = target.closest('.chef-scroller, .tk-pop-body');
  // A list inside that scrolls keeps the finger; the head and the foot of the sheet pull it.
  if (target.closest(HOLDS) || (scroller && scroller.scrollHeight > scroller.clientHeight + 1)) return;
  followPull(event.nativeEvent, 'y', (way) => {
    if (way < 0) return null;
    const height = sheet.offsetHeight;
    let gone = 0;
    const back = () => {
      const from = sheet.style.transform;
      sheet.style.transform = '';
      room.style.removeProperty('--scrim-left');
      if (from && !lessMotion()) sheet.animate([{ transform: from }, { transform: 'none' }], { duration: motionMs('transition'), easing: motionEase('settle') });
    };
    sheet.style.animation = 'none';
    return {
      move: (travel) => {
        gone = Math.max(0, travel);
        sheet.style.transform = `translateY(${gone}px)`;
        room.style.setProperty('--scrim-left', String(1 - 0.7 * Math.min(1, gone / height)));
      },
      end: (speed) => {
        if (speed < 0.5 && (gone < height * 0.35 || speed < -0.1)) { back(); return; }
        close();
        // A sheet that asks first, or that is still working, stays.
        requestAnimationFrame(() => { if (sheet.isConnected && !room.hidden) back(); else Object.assign(sheet.style, { transform: '', animation: '' }); });
      },
      cancel: back,
    };
  });
};
