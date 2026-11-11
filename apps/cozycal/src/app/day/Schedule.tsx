import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent, PointerEvent, RefObject } from 'react';

import { blocks as blocksCollection } from '../data/db.ts';
import type { Block, Subject } from '../data/db.ts';
import { assignLanes } from '../lib/lanes.ts';
import type { Lane } from '../lib/lanes.ts';
import {
  clamp,
  formatDuration,
  formatTime,
  minutesNow,
  moveRange,
  resizeRange,
} from '../lib/time.ts';
import type { Hours } from '../lib/time.ts';
import { blockLabel } from './blockLabel.ts';

/** Height of the grid on the page. The visible hours are stretched to fill it. */
const GRID_HEIGHT = 900;
const DEFAULT_LENGTH = 60;
const RESIZE_ZONE_PX = 14;
const DRAG_THRESHOLD_PX = 6;

interface ScheduleProps {
  blocks: readonly Block[];
  subjects: ReadonlyMap<string, Subject>;
  /** Minutes already studied, by block id. */
  studied: ReadonlyMap<string, number>;
  isToday: boolean;
  hours: Hours;
  onCreate: (start: number, end: number) => void;
  onOpen: (block: Block) => void;
}

/** The time grid of the paper page. */
export function Schedule({
  blocks,
  subjects,
  studied,
  isToday,
  hours,
  onCreate,
  onOpen,
}: ScheduleProps) {
  const grid = useRef<HTMLDivElement>(null);
  const lanes = assignLanes(blocks);
  const now = useMinutesNow(isToday);
  const dayLength = hours.end - hours.start;
  /** Logical pixels per minute. */
  const scale = GRID_HEIGHT / dayLength;
  const hourMarks = Array.from(
    { length: Math.floor(dayLength / 60) + 1 },
    (_, index) => hours.start + index * 60,
  );

  function createAt(event: MouseEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const minute = hours.start + ((event.clientY - rect.top) / rect.height) * dayLength;
    const start = clamp(Math.floor(minute / 30) * 30, hours.start, hours.end - DEFAULT_LENGTH);
    onCreate(start, start + DEFAULT_LENGTH);
  }

  return (
    <div className="sched">
      <div className="sched-hours" aria-hidden="true">
        {hourMarks.map((hour) => (
          <span key={hour} style={{ top: (hour - hours.start) * scale }}>
            {formatTime(hour)}
          </span>
        ))}
      </div>
      {/* Tapping an empty slot is a shortcut; the "add" button below does the same by keyboard. */}
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div
        ref={grid}
        className="sched-grid"
        style={{ height: GRID_HEIGHT, '--hour': `${60 * scale}px` } as CSSProperties}
        onClick={createAt}
      >
        {blocks.map((block) => (
          <ScheduleBlock
            key={block.id}
            block={block}
            subject={block.subjectId ? subjects.get(block.subjectId) : undefined}
            lane={lanes.get(block.id) ?? { lane: 0, lanes: 1 }}
            studied={studied.get(block.id) ?? 0}
            grid={grid}
            hours={hours}
            onOpen={onOpen}
          />
        ))}
        {now !== null && now >= hours.start && now <= hours.end && (
          <div
            className="sched-now"
            style={{ top: (now - hours.start) * scale }}
            aria-hidden="true"
          />
        )}
      </div>
    </div>
  );
}

function useMinutesNow(enabled: boolean): number | null {
  const [now, setNow] = useState(() => minutesNow());
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setNow(minutesNow()), 30_000);
    return () => clearInterval(timer);
  }, [enabled]);
  return enabled ? now : null;
}

interface Drag {
  mode: 'move' | 'resize';
  startY: number;
  moved: boolean;
}

interface ScheduleBlockProps {
  block: Block;
  subject: Subject | undefined;
  lane: Lane;
  studied: number;
  grid: RefObject<HTMLDivElement | null>;
  hours: Hours;
  onOpen: (block: Block) => void;
}

function ScheduleBlock({ block, subject, lane, studied, grid, hours, onOpen }: ScheduleBlockProps) {
  const drag = useRef<Drag | null>(null);
  const justDragged = useRef(false);
  const [preview, setPreview] = useState<{ start: number; end: number } | null>(null);

  const start = preview?.start ?? block.start;
  const end = preview?.end ?? block.end;

  function rangeAt(current: Drag, clientY: number) {
    const rect = grid.current?.getBoundingClientRect();
    if (!rect) return { start: block.start, end: block.end };
    const delta = ((clientY - current.startY) / rect.height) * (hours.end - hours.start);
    return current.mode === 'move'
      ? moveRange(block.start, block.end, delta, hours)
      : resizeRange(block.start, block.end, delta, hours);
  }

  function onPointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const mode = rect.bottom - event.clientY <= RESIZE_ZONE_PX ? 'resize' : 'move';
    drag.current = { mode, startY: event.clientY, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current) return;
    if (!current.moved && Math.abs(event.clientY - current.startY) < DRAG_THRESHOLD_PX) return;
    current.moved = true;
    setPreview(rangeAt(current, event.clientY));
  }

  function onPointerUp(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    drag.current = null;
    setPreview(null);
    if (!current?.moved) return;
    justDragged.current = true;
    const next = rangeAt(current, event.clientY);
    if (next.start === block.start && next.end === block.end) return;
    blocksCollection.update(block.id, (draft) => {
      draft.start = next.start;
      draft.end = next.end;
    });
  }

  function onPointerCancel() {
    drag.current = null;
    setPreview(null);
  }

  function onClick() {
    if (justDragged.current) {
      justDragged.current = false;
      return;
    }
    onOpen(block);
  }

  const width = 100 / lane.lanes;
  const length = end - start;
  const scale = GRID_HEIGHT / (hours.end - hours.start);

  return (
    <button
      type="button"
      className={preview ? 'sched-block is-dragging' : 'sched-block'}
      data-color={subject?.color ?? 'none'}
      data-short={length < 45 ? '' : undefined}
      style={{
        top: (start - hours.start) * scale,
        height: length * scale,
        left: `${lane.lane * width}%`,
        width: `${width}%`,
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onClick={onClick}
    >
      <span className="sched-block-title">{blockLabel(block, subject)}</span>
      <span className="sched-block-meta">
        {formatTime(start)} – {formatTime(end)} ·{' '}
        {studied > 0 ? `✓ ${formatDuration(studied)} étudié` : formatDuration(length)}
      </span>
      <span className="sched-block-grip" aria-hidden="true" />
    </button>
  );
}
