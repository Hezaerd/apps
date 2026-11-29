import { useNavigate } from '@tanstack/react-router';
import type { NavigateOptions, UseNavigateResult } from '@tanstack/react-router';
import { useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

import { axisOf, turnBetween, turnOf, velocityOf } from '../lib/swipe.ts';
import type { Sample, Turn } from '../lib/swipe.ts';

type Swipe =
  | { kind: 'idle' }
  /** Down, but not yet past the slop. `from` is where a moving page was caught. */
  | { kind: 'pending'; pointer: number; x: number; y: number; from: number }
  | {
      kind: 'tracking';
      pointer: number;
      x: number;
      from: number;
      width: number;
      samples: Sample[];
    }
  | { kind: 'settling' }
  | { kind: 'leaving'; turn: Turn }
  | { kind: 'entering' };

const TEXT_FIELDS = 'input, textarea, select, [contenteditable]';
const MAX_SAMPLES = 32;

interface Destinations {
  prev: NavigateOptions;
  next: NavigateOptions;
  enabled: boolean;
  navigate: UseNavigateResult<string>;
}

interface PageSwipeOptions {
  pageId: string;
  /** Where a swipe to the right leads, the same place as the ‹ arrow. */
  prev: NavigateOptions;
  /** Where a swipe to the left leads, the same place as the › arrow. */
  next: NavigateOptions;
  enabled: boolean;
}

/**
 * Lets the user swipe the page sideways to the previous or next one. Returns the ref for the element
 * that holds the page content: it follows the finger, then slides off and the new page slides in.
 * Arrow links that change the page id play the same slide.
 */
export function usePageSwipe({ pageId, prev, next, enabled }: PageSwipeOptions) {
  const navigate = useNavigate();
  const [surface, setSurface] = useState<HTMLElement | null>(null);
  const latest = useRef<Destinations>({ prev, next, enabled, navigate });
  const controller = useRef<ReturnType<typeof pageSwiper> | null>(null);
  const shown = useRef(pageId);

  useLayoutEffect(() => {
    latest.current = { prev, next, enabled, navigate };
  });

  useLayoutEffect(() => {
    if (!surface) return;
    const swiper = pageSwiper(surface, latest);
    controller.current = swiper;
    return () => {
      swiper.destroy();
      controller.current = null;
    };
  }, [surface]);

  useLayoutEffect(() => {
    const turn = turnBetween(shown.current, pageId);
    shown.current = pageId;
    if (turn) controller.current?.enter(turn);
  }, [pageId]);

  return setSurface;
}

function pageSwiper(element: HTMLElement, latest: RefObject<Destinations>) {
  let swipe: Swipe = { kind: 'idle' };
  // A swipe, or a touch that caught a moving page, must not also tap what is under the finger.
  let swallowClick = false;

  function set(next: Swipe) {
    swipe = next;
    if (next.kind === 'idle') delete element.dataset.swipe;
    else element.dataset.swipe = next.kind;
  }

  function place(offset: number) {
    element.style.transform = offset ? `translateX(${offset}px)` : '';
  }

  /**
   * Moves the page through the state's CSS transition, to `offset` or where it is when null.
   * Runs `done` once it ends, unless a touch or a new page cut it short.
   */
  function animate(state: Swipe, offset: number | null, opacity: '' | '0', done: () => void) {
    // Commits where the page is now: a lift in the same frame as the last move would otherwise jump.
    element.getBoundingClientRect();
    set(state);
    if (offset !== null) place(offset);
    element.style.opacity = opacity;
    void Promise.all(element.getAnimations().map((animation) => animation.finished)).then(
      () => {
        if (swipe === state) done();
      },
      () => {},
    );
  }

  function settle() {
    animate({ kind: 'settling' }, 0, '', () => set({ kind: 'idle' }));
  }

  function leave(turn: Turn) {
    const away = turn === 'next' ? -innerWidth : innerWidth;
    const reduced = reducedMotion();
    animate({ kind: 'leaving', turn }, reduced ? null : away, reduced ? '0' : '', () => {
      const { navigate, [turn]: destination } = latest.current;
      void navigate(destination);
    });
  }

  function enter(turn: Turn) {
    const reduced = reducedMotion();
    set({ kind: 'idle' });
    place(reduced ? 0 : turn === 'next' ? innerWidth : -innerWidth);
    element.style.opacity = reduced ? '0' : '';
    animate({ kind: 'entering' }, 0, '', () => set({ kind: 'idle' }));
  }

  function onPointerDown(event: PointerEvent) {
    swallowClick = false;
    if (event.pointerType === 'mouse' || !latest.current.enabled) return;
    if (swipe.kind === 'pending' || swipe.kind === 'tracking') {
      // A second finger is a pinch, not a swipe.
      settle();
      return;
    }
    const target = event.target as Element;
    if (ownsGesture(target) || scrollsSideways(target, element)) return;

    let from = 0;
    if (swipe.kind !== 'idle') {
      from = new DOMMatrixReadOnly(getComputedStyle(element).transform).m41;
      swallowClick = true;
    }
    set({ kind: 'pending', pointer: event.pointerId, x: event.clientX, y: event.clientY, from });
    place(from);
    element.style.opacity = '';
  }

  function onPointerMove(event: PointerEvent) {
    if (swipe.kind === 'pending' && swipe.pointer === event.pointerId) {
      const axis = axisOf(event.clientX - swipe.x, event.clientY - swipe.y);
      if (axis === 'x') {
        element.setPointerCapture(event.pointerId);
        set({
          kind: 'tracking',
          pointer: event.pointerId,
          x: event.clientX,
          from: swipe.from,
          width: element.getBoundingClientRect().width,
          samples: [{ x: event.clientX, t: event.timeStamp }],
        });
      } else if (axis === 'y') {
        // The browser scrolls the page; a caught page goes back to rest.
        settle();
      }
    } else if (swipe.kind === 'tracking' && swipe.pointer === event.pointerId) {
      swipe.samples.push({ x: event.clientX, t: event.timeStamp });
      if (swipe.samples.length > MAX_SAMPLES) swipe.samples.shift();
      place(swipe.from + event.clientX - swipe.x);
    }
  }

  function onPointerUp(event: PointerEvent) {
    if (swipe.kind === 'pending' && swipe.pointer === event.pointerId) {
      settle();
    } else if (swipe.kind === 'tracking' && swipe.pointer === event.pointerId) {
      swipe.samples.push({ x: event.clientX, t: event.timeStamp });
      swallowClick = true;
      const offset = swipe.from + event.clientX - swipe.x;
      const turn = turnOf(offset, velocityOf(swipe.samples), swipe.width);
      if (turn === 'stay') settle();
      else leave(turn);
    }
  }

  function onPointerCancel(event: PointerEvent) {
    if (
      (swipe.kind === 'pending' || swipe.kind === 'tracking') &&
      swipe.pointer === event.pointerId
    )
      settle();
  }

  function onClick(event: MouseEvent) {
    if (!swallowClick) return;
    swallowClick = false;
    event.preventDefault();
    event.stopPropagation();
  }

  element.addEventListener('pointerdown', onPointerDown);
  element.addEventListener('pointermove', onPointerMove);
  element.addEventListener('pointerup', onPointerUp);
  element.addEventListener('pointercancel', onPointerCancel);
  element.addEventListener('click', onClick, { capture: true });

  return {
    enter,
    destroy() {
      element.removeEventListener('pointerdown', onPointerDown);
      element.removeEventListener('pointermove', onPointerMove);
      element.removeEventListener('pointerup', onPointerUp);
      element.removeEventListener('pointercancel', onPointerCancel);
      element.removeEventListener('click', onClick, { capture: true });
      set({ kind: 'idle' });
      place(0);
      element.style.opacity = '';
    },
  };
}

/**
 * A schedule block drags itself, and a field being edited needs the drag for its caret. A field
 * that is not focused does not: a phone page is mostly fields, and it must still swipe.
 */
function ownsGesture(target: Element): boolean {
  if (target.closest('.sched-block')) return true;
  const field = target.closest(TEXT_FIELDS);
  return field !== null && field === document.activeElement;
}

function reducedMotion(): boolean {
  return matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function scrollsSideways(target: Element, surface: Element): boolean {
  for (let node: Element | null = target; node && node !== surface; node = node.parentElement) {
    if (
      node.scrollWidth > node.clientWidth &&
      /auto|scroll/.test(getComputedStyle(node).overflowX)
    ) {
      return true;
    }
  }
  return false;
}
