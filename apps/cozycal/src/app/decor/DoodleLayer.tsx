import { eq, useLiveQuery } from '@tanstack/react-db';
import { useRef, useState } from 'react';
import type { PointerEvent } from 'react';

import { strokes } from '../data/db.ts';
import { PAGE_HEIGHT, PAGE_WIDTH } from './geometry.ts';
import type { Point } from './geometry.ts';
import { eraserTouches, extendStroke, strokePath } from './ink.ts';
import type { Pen } from './ink.ts';

interface DoodleLayerProps {
  pageId: string;
  /** The pen in hand, or null when the page is not being drawn on. */
  pen: Pen | null;
  /** Called with the id of each finished stroke, so it can be undone. */
  onStroke: (id: string) => void;
}

export function DoodleLayer({ pageId, pen, onStroke }: DoodleLayerProps) {
  const { data: pageStrokes } = useLiveQuery({
    query: (q) =>
      q
        .from({ stroke: strokes })
        .where(({ stroke }) => eq(stroke.page, pageId))
        .orderBy(({ stroke }) => stroke.createdAt),
  });

  const layer = useRef<SVGSVGElement>(null);
  // The pointer that is drawing. A palm resting on the screen is a second pointer, and ignored.
  const drawing = useRef<number | null>(null);
  // The stroke being drawn lives in a ref, which is always current; the state only redraws it.
  const stroke = useRef<number[]>([]);
  const [live, setLive] = useState<number[] | null>(null);

  if (pageStrokes.length === 0 && !pen) return null;

  function toPage(event: { clientX: number; clientY: number }): Point {
    const rect = layer.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: ((event.clientX - rect.left) * PAGE_WIDTH) / rect.width,
      y: ((event.clientY - rect.top) * PAGE_HEIGHT) / rect.height,
    };
  }

  function erase(point: Point) {
    for (const drawn of pageStrokes) {
      if (eraserTouches(drawn.points, drawn.width, point)) strokes.delete(drawn.id);
    }
  }

  function onPointerDown(event: PointerEvent<SVGSVGElement>) {
    if (!pen || drawing.current !== null) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drawing.current = event.pointerId;
    const point = toPage(event);
    if (pen.eraser) {
      erase(point);
      return;
    }
    stroke.current = extendStroke([], point);
    setLive(stroke.current);
  }

  function onPointerMove(event: PointerEvent<SVGSVGElement>) {
    if (!pen || drawing.current !== event.pointerId) return;
    // The browser groups fast movements; reading them all keeps quick strokes round.
    const samples = event.nativeEvent.getCoalescedEvents?.() ?? [];
    const points = (samples.length > 0 ? samples : [event.nativeEvent]).map(toPage);
    if (pen.eraser) {
      for (const point of points) erase(point);
      return;
    }
    for (const point of points) stroke.current = extendStroke(stroke.current, point);
    setLive(stroke.current);
  }

  function onPointerEnd(event: PointerEvent<SVGSVGElement>) {
    if (drawing.current !== event.pointerId) return;
    drawing.current = null;
    if (pen && !pen.eraser && stroke.current.length >= 2) {
      const id = crypto.randomUUID();
      strokes.insert({
        id,
        page: pageId,
        points: stroke.current,
        color: pen.color,
        width: pen.width,
        createdAt: Date.now(),
      });
      onStroke(id);
    }
    setLive(null);
  }

  return (
    <svg
      ref={layer}
      className="doodle-layer"
      data-drawing={pen ? (pen.eraser ? 'eraser' : 'pen') : undefined}
      viewBox={`0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}`}
      aria-hidden="true"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
    >
      {pageStrokes.map((drawn) => (
        <path
          key={drawn.id}
          d={strokePath(drawn.points)}
          stroke={drawn.color}
          strokeWidth={drawn.width}
        />
      ))}
      {live && pen && <path d={strokePath(live)} stroke={pen.color} strokeWidth={pen.width} />}
    </svg>
  );
}
