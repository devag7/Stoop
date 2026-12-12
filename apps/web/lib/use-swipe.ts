'use client';

import { type RefObject, useEffect, useRef } from 'react';

export type SwipeDirection = 'left' | 'right' | 'up' | 'down';

/** How far a finger must travel, in CSS pixels, for a slow drag to count. */
export const SWIPE_DISTANCE = 64;
/** A quick flick counts sooner: past this distance, at this speed (px/ms). */
const FLICK_DISTANCE = 24;
const FLICK_SPEED = 0.5;
/** Movement under this is a tap or a wobble, and decides nothing yet. */
const SLOP = 10;
/** Where a drag means something else: typing, selecting, scrubbing media. */
const NOT_A_SWIPE =
  'input, textarea, select, video, audio, [contenteditable="true"], [data-no-swipe]';

/**
 * Which way a finished gesture went, or null when it was not a swipe.
 *
 * The axis is the one the finger moved along most once it left the slop, so
 * a mostly vertical scroll that drifts sideways is never read as a swipe.
 */
export function swipeDirection(
  dx: number,
  dy: number,
  ms: number,
  axis: 'x' | 'y' | null = null,
): SwipeDirection | null {
  const along = axis ?? (Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y');
  const distance = Math.abs(along === 'x' ? dx : dy);
  const speed = distance / Math.max(ms, 1);
  const far = distance >= SWIPE_DISTANCE || (distance >= FLICK_DISTANCE && speed >= FLICK_SPEED);
  if (!far) return null;
  if (along === 'x') return dx < 0 ? 'left' : 'right';
  return dy < 0 ? 'up' : 'down';
}

type Options = {
  /** Called once per gesture that counts, with its direction. */
  onSwipe: (direction: SwipeDirection) => void;
  /** Off while the element is not something a swipe should act on. */
  enabled?: boolean;
  /**
   * Move the element with the finger in this one direction (never the other
   * way), so the gesture feels like dragging the thing away. A gesture that
   * does not count springs back.
   */
  follow?: SwipeDirection;
  /**
   * After a gesture that counts: `reset` puts the element back (it stays on
   * the page, hidden), `keep` leaves it where the finger left it (it is about
   * to unmount, and snapping back first would flash).
   */
  release?: 'reset' | 'keep';
};

/**
 * Swipe gestures on one element, for touch only.
 *
 * Mouse and pen are left alone: on a desktop a drag selects text. The element
 * needs a `touch-action` that leaves the swiped axis to us (`pan-y` for a
 * sideways swipe, `pinch-zoom` for both), or the browser claims the gesture
 * for scrolling and cancels it. That includes every scroll container inside
 * the element: a scroller hands panning back to the browser for everything in
 * it, so the element's own `touch-action` stops there, and a drag that starts
 * in the list was Chrome's whenever anything could pan sideways (found in CI,
 * Dec 12). Give each such scroller `touch-pan-y` too.
 *
 * Only `translate` is written while following, never `transform`, so the
 * element's own animations (which use `transform`) are untouched.
 */
export function useSwipe(element: RefObject<HTMLElement | null>, options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const enabled = options.enabled ?? true;

  useEffect(() => {
    const node = element.current;
    if (!node || !enabled) return;

    let start: { x: number; y: number; id: number; at: number } | null = null;
    let axis: 'x' | 'y' | null = null;

    const offset = (dx: number, dy: number) => {
      const follow = latest.current.follow;
      if (follow === 'left') return `${Math.min(dx, 0)}px 0`;
      if (follow === 'right') return `${Math.max(dx, 0)}px 0`;
      if (follow === 'up') return `0 ${Math.min(dy, 0)}px`;
      if (follow === 'down') return `0 ${Math.max(dy, 0)}px`;
      return '';
    };
    const followsAxis = () => {
      const follow = latest.current.follow;
      if (!follow) return null;
      return follow === 'left' || follow === 'right' ? 'x' : 'y';
    };
    const springBack = () => {
      if (!node.style.translate) return;
      node.style.transition = 'translate 180ms cubic-bezier(0.2, 0, 0, 1)';
      node.style.translate = '';
      const done = () => {
        node.style.transition = '';
        node.removeEventListener('transitionend', done);
      };
      node.addEventListener('transitionend', done);
      window.setTimeout(done, 240);
    };

    const down = (event: PointerEvent) => {
      if (event.pointerType !== 'touch' || !event.isPrimary) return;
      if ((event.target as Element | null)?.closest(NOT_A_SWIPE)) return;
      start = { x: event.clientX, y: event.clientY, id: event.pointerId, at: event.timeStamp };
      axis = null;
    };
    const move = (event: PointerEvent) => {
      if (!start || event.pointerId !== start.id) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (!axis) {
        if (Math.hypot(dx, dy) < SLOP) return;
        axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
      }
      if (axis === followsAxis()) {
        node.style.transition = '';
        node.style.translate = offset(dx, dy);
      }
    };
    const up = (event: PointerEvent) => {
      if (!start || event.pointerId !== start.id) return;
      const direction = axis
        ? swipeDirection(
            event.clientX - start.x,
            event.clientY - start.y,
            event.timeStamp - start.at,
            axis,
          )
        : null;
      start = null;
      axis = null;
      if (!direction) {
        springBack();
        return;
      }
      const { follow, release = 'reset' } = latest.current;
      if (direction !== follow || release === 'reset') node.style.translate = '';
      latest.current.onSwipe(direction);
    };
    const cancel = (event: PointerEvent) => {
      if (!start || event.pointerId !== start.id) return;
      start = null;
      axis = null;
      springBack();
    };

    node.addEventListener('pointerdown', down);
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', up);
    node.addEventListener('pointercancel', cancel);
    return () => {
      node.removeEventListener('pointerdown', down);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', up);
      node.removeEventListener('pointercancel', cancel);
      node.style.translate = '';
      node.style.transition = '';
    };
  }, [element, enabled]);
}
