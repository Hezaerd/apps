import { eq, useLiveQuery } from '@tanstack/react-db';
import { useRef, useState } from 'react';
import type { PointerEvent } from 'react';

import { strokes } from '../data/db.ts';
import type { Stroke } from '../data/db.ts';
import { PAGE_HEIGHT, PAGE_WIDTH } from './geometry.ts';
import type { Point } from './geometry.ts';
import { eraserSweep, eraseStroke, extendStroke, strokePath } from './ink.ts';
import type { Pen } from './ink.ts';

interface DoodleLayerProps {
  pageId: string;
  /** The pen in hand, or null when the page is not being drawn on. */
  pen: Pen | null;
  onEdit: (edit: { added: string[]; removed: Stroke[] }) => void;
}

export function DoodleLayer({ pageId, pen, onEdit }: DoodleLayerProps) {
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
  const erased = useRef(new Map<string, number[][]>());
  const [remaining, setRemaining] = useState(new Map<string, number[][]>());
  const previousEraser = useRef<Point | null>(null);
  const [eraserPosition, setEraserPosition] = useState<Point | null>(null);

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
    if (!pen) return;
    const centres = previousEraser.current
      ? eraserSweep(previousEraser.current, point, pen.eraserSize)
      : [point];
    for (const centre of centres) {
      for (const drawn of pageStrokes) {
        const pieces = erased.current.get(drawn.id) ?? [drawn.points];
        let changed = false;
        const next = pieces.flatMap((piece) => {
          const clipped = eraseStroke(piece, drawn.width, centre, pen.eraserSize);
          if (clipped === null) return [piece];
          changed = true;
          return clipped;
        });
        if (changed) erased.current.set(drawn.id, next);
      }
    }
    previousEraser.current = point;
    setRemaining(new Map(erased.current));
  }

  function onPointerDown(event: PointerEvent<SVGSVGElement>) {
    if (!pen || drawing.current !== null) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drawing.current = event.pointerId;
    const point = toPage(event);
    if (pen.eraser) {
      setEraserPosition(point);
      erase(point);
      return;
    }
    stroke.current = extendStroke([], point);
    setLive(stroke.current);
  }

  function onPointerMove(event: PointerEvent<SVGSVGElement>) {
    if (!pen) return;
    if (drawing.current !== null && drawing.current !== event.pointerId) return;
    if (pen.eraser) setEraserPosition(toPage(event));
    if (drawing.current !== event.pointerId) return;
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
    if (previousEraser.current) {
      const originals = pageStrokes.filter((drawn) => erased.current.has(drawn.id));
      const replacements = originals.flatMap((drawn) =>
        erased.current.get(drawn.id)!.map((points) => ({
          id: crypto.randomUUID(),
          page: drawn.page,
          points,
          color: drawn.color,
          width: drawn.width,
          createdAt: drawn.createdAt,
        })),
      );
      if (originals.length > 0) strokes.delete(originals.map((drawn) => drawn.id));
      if (replacements.length > 0) strokes.insert(replacements);
      if (originals.length > 0) {
        onEdit({ added: replacements.map((piece) => piece.id), removed: originals });
      }
      erased.current = new Map();
      setRemaining(erased.current);
      previousEraser.current = null;
    } else if (pen && !pen.eraser && stroke.current.length >= 2) {
      const id = crypto.randomUUID();
      strokes.insert({
        id,
        page: pageId,
        points: stroke.current,
        color: pen.color,
        width: pen.width,
        createdAt: Date.now(),
      });
      onEdit({ added: [id], removed: [] });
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
      onPointerLeave={() => setEraserPosition(null)}
    >
      {pageStrokes.flatMap((drawn) =>
        (remaining.get(drawn.id) ?? [drawn.points]).map((points) => (
          <path
            key={`${drawn.id}@${points[0]},${points[1]}`}
            d={strokePath(points)}
            stroke={drawn.color}
            strokeWidth={drawn.width}
          />
        )),
      )}
      {live && pen && <path d={strokePath(live)} stroke={pen.color} strokeWidth={pen.width} />}
      {pen?.eraser && eraserPosition && (
        <circle
          className="doodle-eraser"
          cx={eraserPosition.x}
          cy={eraserPosition.y}
          r={pen.eraserSize}
        />
      )}
    </svg>
  );
}
