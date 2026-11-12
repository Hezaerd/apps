import { eq, useLiveQuery } from '@tanstack/react-db';
import { useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react';

import { decorations } from '../data/db.ts';
import type { Decoration } from '../data/db.ts';
import { PAGE_HEIGHT, PAGE_WIDTH, handleDragged, moved, pinched, placementOf } from './geometry.ts';
import type { Placement, Point } from './geometry.ts';
import { useImageUrl } from './images.ts';
import { isStarter, starterSticker } from './stickers.ts';
import { washi } from './washi.ts';

type Gesture =
  | { kind: 'move'; id: string; pointer: number; from: Point; start: Placement }
  | { kind: 'handle'; id: string; pointer: number; start: Placement }
  | {
      kind: 'pinch';
      id: string;
      pointers: [number, number];
      from: [Point, Point];
      start: Placement;
    };

interface DecorLayerProps {
  pageId: string;
  /** While editing, the layer takes every touch; otherwise touches go through to the page. */
  editing: boolean;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}

const KIND_LABEL: Record<Decoration['kind'], string> = {
  sticker: 'Autocollant',
  photo: 'Photo',
  washi: 'Ruban',
};

const NUDGE: Record<string, Point> = {
  ArrowLeft: { x: -4, y: 0 },
  ArrowRight: { x: 4, y: 0 },
  ArrowUp: { x: 0, y: -4 },
  ArrowDown: { x: 0, y: 4 },
};

export function DecorLayer({ pageId, editing, selectedId, onSelect }: DecorLayerProps) {
  const { data: items } = useLiveQuery({
    query: (q) => q.from({ item: decorations }).where(({ item }) => eq(item.page, pageId)),
  });

  const layer = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture | null>(null);
  // The placement under the fingers. It is saved once, when the gesture ends.
  const [draft, setDraft] = useState<{ id: string; placement: Placement } | null>(null);

  if (items.length === 0 && !editing) return null;

  function toPage(event: PointerEvent): Point {
    const rect = layer.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: ((event.clientX - rect.left) * PAGE_WIDTH) / rect.width,
      y: ((event.clientY - rect.top) * PAGE_HEIGHT) / rect.height,
    };
  }

  function current(id: string): { item: Decoration; placement: Placement } | undefined {
    const item = items.find((candidate) => candidate.id === id);
    if (!item) return undefined;
    return { item, placement: draft?.id === id ? draft.placement : placementOf(item) };
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    const point = toPage(event);
    const target = event.target as Element;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, point);

    const held = [...pointers.current.entries()];
    const selected = selectedId ? current(selectedId) : undefined;
    const [first, second] = held;
    if (held.length === 2 && first && second && selected) {
      gesture.current = {
        kind: 'pinch',
        id: selected.item.id,
        pointers: [first[0], second[0]],
        from: [first[1], second[1]],
        start: selected.placement,
      };
      return;
    }
    if (held.length > 1) return;

    if (target.closest('[data-handle]') && selected) {
      gesture.current = {
        kind: 'handle',
        id: selected.item.id,
        pointer: event.pointerId,
        start: selected.placement,
      };
      return;
    }

    const id = target.closest<HTMLElement>('[data-decor]')?.dataset.decor;
    const touched = id ? current(id) : undefined;
    onSelect(touched?.item.id ?? null);
    gesture.current = touched
      ? {
          kind: 'move',
          id: touched.item.id,
          pointer: event.pointerId,
          from: point,
          start: touched.placement,
        }
      : null;
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId)) return;
    const point = toPage(event);
    pointers.current.set(event.pointerId, point);

    const active = gesture.current;
    const item = active && items.find((candidate) => candidate.id === active.id);
    if (!active || !item) return;

    let placement: Placement;
    if (active.kind === 'move') {
      placement = moved(active.start, active.from, point);
    } else if (active.kind === 'handle') {
      placement = handleDragged(active.start, point, item.kind);
    } else {
      const a = pointers.current.get(active.pointers[0]);
      const b = pointers.current.get(active.pointers[1]);
      if (!a || !b) return;
      placement = pinched(active.start, active.from, [a, b], item.kind);
    }
    setDraft({ id: active.id, placement });
  }

  function onPointerEnd(event: PointerEvent<HTMLDivElement>) {
    pointers.current.delete(event.pointerId);
    const active = gesture.current;
    if (!active) return;
    const involved =
      active.kind === 'pinch'
        ? active.pointers.includes(event.pointerId)
        : active.pointer === event.pointerId;
    if (!involved) return;

    gesture.current = null;
    if (draft && decorations.has(draft.id)) {
      const { placement } = draft;
      decorations.update(draft.id, (item) => {
        Object.assign(item, placement);
      });
    }
    setDraft(null);
  }

  function onKeyDown(event: KeyboardEvent, item: Decoration) {
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      decorations.delete(item.id);
      onSelect(null);
      return;
    }
    const step = NUDGE[event.key];
    if (!step) return;
    event.preventDefault();
    const next = moved(placementOf(item), { x: 0, y: 0 }, step);
    decorations.update(item.id, (row) => {
      Object.assign(row, next);
    });
  }

  const sorted = items.toSorted((a, b) => a.z - b.z);

  return (
    <div
      ref={layer}
      className="decor-layer"
      data-editing={editing || undefined}
      data-selected={(editing && selectedId !== null) || undefined}
      onPointerDown={editing ? onPointerDown : undefined}
      onPointerMove={editing ? onPointerMove : undefined}
      onPointerUp={editing ? onPointerEnd : undefined}
      onPointerCancel={editing ? onPointerEnd : undefined}
    >
      {sorted.map((item, index) => {
        const placement = draft?.id === item.id ? draft.placement : placementOf(item);
        const style: CSSProperties = {
          left: placement.x - placement.width / 2,
          top: placement.y - placement.height / 2,
          width: placement.width,
          height: placement.height,
          rotate: `${placement.rotation}deg`,
          zIndex: index + 1,
        };
        if (!editing) {
          return (
            <div key={item.id} className="decor-item" data-kind={item.kind} style={style}>
              <DecorImage item={item} />
            </div>
          );
        }
        const selected = item.id === selectedId;
        return (
          <button
            key={item.id}
            type="button"
            className="decor-item"
            data-kind={item.kind}
            data-decor={item.id}
            aria-pressed={selected}
            aria-label={KIND_LABEL[item.kind]}
            style={style}
            onClick={() => onSelect(item.id)}
            onKeyDown={(event) => onKeyDown(event, item)}
          >
            <DecorImage item={item} />
            {selected && <span className="decor-handle" data-handle aria-hidden="true" />}
          </button>
        );
      })}
    </div>
  );
}

export function DecorImage({ item }: { item: Pick<Decoration, 'kind' | 'source'> }) {
  const starter = item.kind !== 'washi' && isStarter(item.source);
  const imported = useImageUrl(item.kind === 'washi' || starter ? undefined : item.source);

  if (item.kind === 'washi') {
    return <span className="decor-washi" style={{ background: washi(item.source)?.background }} />;
  }
  const url = starter ? starterSticker(item.source)?.url : imported;
  // An image still on its way from another device leaves a soft placeholder.
  if (!url) return <span className="decor-waiting" />;
  return <img className="decor-image" src={url} alt="" draggable={false} />;
}
