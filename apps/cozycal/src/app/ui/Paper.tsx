import { Dialog } from '@base-ui/react/dialog';
import { eq, useLiveQuery } from '@tanstack/react-db';
import type { NavigateOptions } from '@tanstack/react-router';
import { useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { decorations, strokes } from '../data/db.ts';
import type { Stroke } from '../data/db.ts';
import { DecorLayer } from '../decor/DecorLayer.tsx';
import { DecorTray } from '../decor/DecorTray.tsx';
import type { TrayTab } from '../decor/DecorTray.tsx';
import { DoodleLayer } from '../decor/DoodleLayer.tsx';
import { PAGE_HEIGHT, PAGE_WIDTH } from '../decor/geometry.ts';
import { DEFAULT_PEN } from '../decor/ink.ts';
import { usePageSwipe } from './usePageSwipe.ts';

const MAX_SCALE = 1.4;
const COMPACT_BELOW = 640;
const PICTURE_ZOOM = 2.2;

interface Edit {
  page: string;
  added: string[];
  removed: Stroke[];
}

interface PaperProps {
  /** Names the page for its decorations, such as `day:2026-11-10`. */
  pageId: string;
  /** The previous and next page of the same kind, where a sideways swipe leads. */
  prev: NavigateOptions;
  next: NavigateOptions;
  /** `compact` is true on phone-sized screens, where the page reflows into a quick view. */
  children: (compact: boolean) => ReactNode;
}

/**
 * The page is designed at one size and scaled as a whole, so decorations keep their place.
 * Phones get a reflowed quick view instead, plus a picture of the decorated page to look at.
 */
export function Paper({ pageId, prev, next, children }: PaperProps) {
  const fit = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  const [decorating, setDecorating] = useState(false);
  const [selection, setSelection] = useState<{ page: string; id: string } | null>(null);
  const [tab, setTab] = useState<TrayTab>('stickers');
  const [pen, setPen] = useState(DEFAULT_PEN);
  const [history, setHistory] = useState<Edit[]>([]);
  const [picture, setPicture] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const swipeSurface = usePageSwipe({ pageId, prev, next, enabled: !decorating });

  const { data: pageDecorations } = useLiveQuery({
    query: (q) => q.from({ item: decorations }).where(({ item }) => eq(item.page, pageId)),
  });
  const { data: pageStrokes } = useLiveQuery({
    query: (q) => q.from({ stroke: strokes }).where(({ stroke }) => eq(stroke.page, pageId)),
  });

  useLayoutEffect(() => {
    const element = fit.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);

  const selectedId = selection?.page === pageId ? selection.id : null;
  const select = (id: string | null) => setSelection(id ? { page: pageId, id } : null);

  const undoable = history.findLast(
    (edit) => edit.page === pageId && edit.added.every((id) => strokes.has(id)),
  );
  function undo() {
    if (!undoable) return;
    if (undoable.added.length > 0) strokes.delete(undoable.added);
    const missing = undoable.removed.filter((stroke) => !strokes.has(stroke.id));
    if (missing.length > 0) strokes.insert(missing);
    setHistory((edits) => edits.filter((edit) => edit !== undoable));
  }

  let content: ReactNode = null;
  if (width !== null && width < COMPACT_BELOW) {
    content = (
      <div ref={swipeSurface} className="quick">
        {children(true)}
        {pageDecorations.length + pageStrokes.length > 0 && (
          <button
            type="button"
            className="button button-soft button-large picture-open"
            onClick={() => setPicture(true)}
          >
            Voir ma page décorée
          </button>
        )}
        <Dialog.Root
          open={picture}
          onOpenChange={(open) => {
            setPicture(open);
            if (!open) setZoomed(false);
          }}
        >
          <Dialog.Portal>
            <Dialog.Popup className="picture">
              <div className="picture-bar">
                <Dialog.Title className="picture-title">Ma page</Dialog.Title>
                <button
                  type="button"
                  className="button button-soft"
                  onClick={() => setZoomed(!zoomed)}
                >
                  {zoomed ? 'Voir en entier' : 'Agrandir'}
                </button>
                <Dialog.Close className="button">Fermer</Dialog.Close>
              </div>
              <div className="picture-scroll">
                <div
                  className="paper"
                  style={{ zoom: (width / PAGE_WIDTH) * (zoomed ? PICTURE_ZOOM : 1) }}
                  inert
                >
                  <div className="paper-coil" aria-hidden="true" />
                  <div className="paper-page">{children(false)}</div>
                  <DecorLayer pageId={pageId} editing={false} selectedId={null} onSelect={select} />
                  <DoodleLayer pageId={pageId} pen={null} onEdit={() => {}} />
                </div>
              </div>
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      </div>
    );
  } else if (width !== null) {
    const scale = Math.min(width / PAGE_WIDTH, MAX_SCALE);
    content = (
      <>
        {/*
          `scale` rather than `zoom`: inside a zoomed element WebKit divides getBoundingClientRect
          by the zoom while pointer clientX/clientY stay in screen pixels, so ink lands off the pen.
        */}
        <div
          ref={swipeSurface}
          className="paper-swipe"
          style={{ width: PAGE_WIDTH * scale, height: PAGE_HEIGHT * scale }}
        >
          <div
            ref={paper}
            className="paper"
            data-decorating={decorating || undefined}
            style={{ scale: String(scale) }}
          >
            <div className="paper-coil" aria-hidden="true" />
            <div className="paper-page" inert={decorating}>
              {children(false)}
            </div>
            <DecorLayer
              pageId={pageId}
              editing={decorating}
              selectedId={selectedId}
              onSelect={select}
            />
            <DoodleLayer
              pageId={pageId}
              pen={decorating && tab === 'draw' ? pen : null}
              onEdit={(edit) => setHistory((edits) => [...edits, { ...edit, page: pageId }])}
            />
          </div>
        </div>
        {decorating ? (
          <DecorTray
            pageId={pageId}
            paper={paper}
            selectedId={selectedId}
            onSelect={select}
            onDone={() => {
              setDecorating(false);
              setSelection(null);
              setHistory([]);
            }}
            tab={tab}
            onTab={(chosen) => {
              setTab(chosen);
              if (chosen === 'draw') setSelection(null);
            }}
            pen={pen}
            onPen={setPen}
            onUndo={undoable ? undo : undefined}
          />
        ) : (
          <button type="button" className="button decor-start" onClick={() => setDecorating(true)}>
            Décorer
          </button>
        )}
      </>
    );
  }

  return (
    <div ref={fit} className="paper-fit" data-decorating={decorating || undefined}>
      {content}
    </div>
  );
}
