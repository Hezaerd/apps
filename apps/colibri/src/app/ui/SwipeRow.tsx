import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';

const ACTION_WIDTH = 88;
const OPEN_PAST = 64;
const FULL_PAST = 0.6;
const LOCK_PAST = 10;

export interface SwipeAction {
  side: 'start' | 'end';
  label: string;
  name: string;
  className: string;
  full: 'remove' | 'toggle';
  onAction: () => void;
}

type Swipe =
  | { phase: 'idle' }
  | { phase: 'dragging'; reveal: number; armed: boolean }
  | { phase: 'open' }
  | { phase: 'removing'; width: number; height: number };

interface Track {
  pointer: number;
  x: number;
  y: number;
  from: number;
  reveal: number;
  width: number;
  axis: 'x' | 'y' | undefined;
}

export function SwipeRow({
  action,
  className,
  children,
}: {
  action: SwipeAction;
  className?: string;
  children: ReactNode;
}) {
  const [swipe, setSwipe] = useState<Swipe>({ phase: 'idle' });
  const row = useRef<HTMLLIElement>(null);
  const track = useRef<Track | undefined>(undefined);
  const swallowClick = useRef(false);
  const removeNow = useEffectEvent(action.onAction);
  const sign = action.side === 'start' ? 1 : -1;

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
      if (!cancelled) removeNow();
    });
    return () => {
      cancelled = true;
    };
  }, [swipe.phase]);

  function act() {
    const element = row.current;
    if (action.full === 'toggle') {
      action.onAction();
      setSwipe({ phase: 'idle' });
    } else if (element) {
      setSwipe({ phase: 'removing', width: element.offsetWidth, height: element.offsetHeight });
    }
  }

  function settle({ from, reveal, width }: Track) {
    if (reveal > width * FULL_PAST) act();
    else if (reveal < from || reveal < OPEN_PAST) setSwipe({ phase: 'idle' });
    else setSwipe({ phase: 'open' });
  }

  const reveal =
    swipe.phase === 'dragging' ? swipe.reveal : swipe.phase === 'open' ? ACTION_WIDTH : 0;

  function down(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || swipe.phase === 'removing') return;
    swallowClick.current = swipe.phase === 'open';
    track.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      from: reveal,
      reveal,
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
    current.reveal = Math.min(current.width, Math.max(0, current.from + sign * dx));
    setSwipe({
      phase: 'dragging',
      reveal: current.reveal,
      armed: current.reveal > current.width * FULL_PAST,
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
      ? swipe.width - ACTION_WIDTH
      : swipe.phase === 'dragging' && swipe.armed
        ? swipe.reveal - ACTION_WIDTH
        : 0;

  return (
    <li
      ref={row}
      className={className ? `swipe ${className}` : 'swipe'}
      data-phase={swipe.phase}
      data-side={action.side}
      style={
        swipe.phase === 'removing'
          ? ({ '--swipe-height': `${swipe.height}px` } as CSSProperties)
          : undefined
      }
    >
      <button
        type="button"
        className={`swipe-action ${action.className}`}
        aria-label={action.name}
        inert={swipe.phase !== 'open'}
        onClick={act}
      >
        <span className="swipe-label" style={{ transform: `translateX(${sign * labelShift}px)` }}>
          {action.label}
        </span>
      </button>
      <div
        className="swipe-content"
        style={{
          transform:
            swipe.phase === 'removing'
              ? `translateX(${sign * 100}%)`
              : `translateX(${sign * reveal}px)`,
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
