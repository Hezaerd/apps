import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';

const ACTION_WIDTH = 88;
const OPEN_PAST = 64;
const DELETE_PAST = 0.6;
const LOCK_PAST = 10;

type Swipe =
  | { phase: 'idle' }
  | { phase: 'dragging'; offset: number; armed: boolean }
  | { phase: 'open' }
  | { phase: 'removing'; width: number; height: number };

interface Track {
  pointer: number;
  x: number;
  y: number;
  from: number;
  offset: number;
  width: number;
  axis: 'x' | 'y' | undefined;
}

export function SwipeRow({
  label,
  onDelete,
  children,
}: {
  label: string;
  onDelete: () => void;
  children: ReactNode;
}) {
  const [swipe, setSwipe] = useState<Swipe>({ phase: 'idle' });
  const row = useRef<HTMLLIElement>(null);
  const track = useRef<Track | undefined>(undefined);
  const swallowClick = useRef(false);
  const deleteNow = useEffectEvent(onDelete);

  useEffect(() => {
    if (swipe.phase !== 'open') return;
    const close = () => setSwipe({ phase: 'idle' });
    const closeOutside = (event: Event) => {
      if (!row.current?.contains(event.target as Node)) close();
    };
    document.addEventListener('pointerdown', closeOutside, true);
    window.addEventListener('scroll', close, { capture: true, passive: true });
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      window.removeEventListener('scroll', close, { capture: true });
    };
  }, [swipe.phase]);

  useEffect(() => {
    if (swipe.phase !== 'removing' || !row.current) return;
    let cancelled = false;
    const animations = row.current.getAnimations({ subtree: true });
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (!cancelled) deleteNow();
    });
    return () => {
      cancelled = true;
    };
  }, [swipe.phase]);

  function remove() {
    const element = row.current;
    if (!element) return;
    setSwipe({ phase: 'removing', width: element.offsetWidth, height: element.offsetHeight });
  }

  function settle({ from, offset, width }: Track) {
    if (-offset > width * DELETE_PAST) remove();
    else if (offset > from || -offset < OPEN_PAST) setSwipe({ phase: 'idle' });
    else setSwipe({ phase: 'open' });
  }

  const offset =
    swipe.phase === 'dragging' ? swipe.offset : swipe.phase === 'open' ? -ACTION_WIDTH : 0;

  function down(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || swipe.phase === 'removing') return;
    swallowClick.current = swipe.phase === 'open';
    track.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      from: offset,
      offset,
      width: event.currentTarget.offsetWidth,
      axis: undefined,
    };
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const current = track.current;
    if (current?.pointer !== event.pointerId || current.axis === 'y') return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (current.axis === undefined) {
      if (Math.abs(dx) <= LOCK_PAST || Math.abs(dx) <= Math.abs(dy)) {
        if (Math.abs(dy) > LOCK_PAST) current.axis = 'y';
        return;
      }
      current.axis = 'x';
      swallowClick.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    current.offset = Math.min(0, Math.max(-current.width, current.from + dx));
    setSwipe({
      phase: 'dragging',
      offset: current.offset,
      armed: -current.offset > current.width * DELETE_PAST,
    });
  }

  function up(event: PointerEvent<HTMLDivElement>) {
    const current = track.current;
    if (current?.pointer !== event.pointerId) return;
    track.current = undefined;
    if (current.axis === 'x') settle(current);
    else if (current.axis === undefined && current.from !== 0) setSwipe({ phase: 'idle' });
  }

  function cancel(event: PointerEvent<HTMLDivElement>) {
    const current = track.current;
    if (current?.pointer !== event.pointerId) return;
    track.current = undefined;
    if (current.axis === 'x') setSwipe(current.from === 0 ? { phase: 'idle' } : { phase: 'open' });
  }

  const labelShift =
    swipe.phase === 'removing'
      ? ACTION_WIDTH - swipe.width
      : swipe.phase === 'dragging' && swipe.armed
        ? swipe.offset + ACTION_WIDTH
        : 0;

  return (
    <li
      ref={row}
      className="swipe"
      data-phase={swipe.phase}
      style={
        swipe.phase === 'removing'
          ? ({ '--swipe-height': `${swipe.height}px` } as CSSProperties)
          : undefined
      }
    >
      <button
        type="button"
        className="swipe-action"
        aria-label={label}
        inert={swipe.phase !== 'open'}
        onClick={remove}
      >
        <span className="swipe-label" style={{ transform: `translateX(${labelShift}px)` }}>
          Supprimer
        </span>
      </button>
      <div
        className="swipe-content"
        style={{
          transform: swipe.phase === 'removing' ? 'translateX(-100%)' : `translateX(${offset}px)`,
        }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={cancel}
        onClickCapture={(event) => {
          // A keyboard or assistive click has no pointer gesture behind it, so it is never a swipe.
          if (!swallowClick.current || event.detail === 0) return;
          swallowClick.current = false;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {children}
      </div>
    </li>
  );
}
