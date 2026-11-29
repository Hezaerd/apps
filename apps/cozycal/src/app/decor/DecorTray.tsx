import { eq, useLiveQuery } from '@tanstack/react-db';
import { useRef, useState } from 'react';
import type { ChangeEvent, ComponentProps, MouseEvent, PointerEvent, RefObject } from 'react';
import { createPortal } from 'react-dom';

import { useAccount } from '../account/session.ts';
import { THEMES, assets, decorations } from '../data/db.ts';
import type { Asset, Decoration } from '../data/db.ts';
import { savePrefs, usePrefs } from '../data/prefs.ts';
import { useOnline } from '../lib/useOnline.ts';
import { DecorImage } from './DecorLayer.tsx';
import { PAGE_WIDTH, clampToPage, contains, pagePointAt } from './geometry.ts';
import type { Point } from './geometry.ts';
import { importImage, useImageUrl } from './images.ts';
import { ERASER_SIZES, INK_COLORS, INK_WIDTHS } from './ink.ts';
import type { Pen } from './ink.ts';
import { StickerMaker } from './StickerMaker.tsx';
import { STARTER_STICKERS } from './stickers.ts';
import { THEME_LABEL } from './theme.ts';
import { WASHI } from './washi.ts';

export type TrayTab = 'stickers' | 'washi' | 'photos' | 'draw' | 'theme';

const TABS: { id: TrayTab; label: string }[] = [
  { id: 'stickers', label: 'Autocollants' },
  { id: 'washi', label: 'Rubans' },
  { id: 'photos', label: 'Photos' },
  { id: 'draw', label: 'Dessin' },
  { id: 'theme', label: 'Couleurs' },
];

const STICKER_SIZE = 110;
const PHOTO_WIDTH = 260;
const WASHI_SIZE = { width: 260, height: 34 };
const LIFT_DISTANCE = 8;

/** What a shelf item puts on the page, before it has a place there. */
type TrayPick = Pick<Decoration, 'kind' | 'source' | 'width' | 'height'>;

/** `grab` is where the item was held, as a fraction of its width and height. */
type TrayDrag =
  | { phase: 'pressed'; pointer: number; pick: TrayPick; from: Point; grab: Point }
  | { phase: 'dragging'; pointer: number; pick: TrayPick; grab: Point; at: Point; scale: number };

type Dragging = Extract<TrayDrag, { phase: 'dragging' }>;

const tiltOf = (kind: Decoration['kind']) => (kind === 'washi' ? -4 : 0);

function assetPick(asset: Asset): TrayPick {
  const width = asset.kind === 'photo' ? PHOTO_WIDTH : STICKER_SIZE;
  return {
    kind: asset.kind,
    source: asset.id,
    width,
    height: (width * asset.height) / asset.width,
  };
}

interface DecorTrayProps {
  pageId: string;
  /** The `.paper` element, where an item dragged out of the tray can land. */
  paper: RefObject<HTMLDivElement | null>;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onDone: () => void;
  tab: TrayTab;
  onTab: (tab: TrayTab) => void;
  pen: Pen;
  onPen: (pen: Pen) => void;
  /** Undoes the last drawing or erase gesture, or undefined when there is nothing to undo. */
  onUndo: (() => void) | undefined;
}

export function DecorTray({
  pageId,
  paper,
  selectedId,
  onSelect,
  onDone,
  tab,
  onTab,
  pen,
  onPen,
  onUndo,
}: DecorTrayProps) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [making, setMaking] = useState(false);
  // Drawing a sticker is done by the server, for the signed-in account only.
  const account = useAccount();
  const online = useOnline();
  const canMake = account === 'signed-in' && online;
  const { theme } = usePrefs();
  const tray = useRef<HTMLElement>(null);
  const drag = useRef<TrayDrag | null>(null);
  const [ghost, setGhost] = useState<Dragging | null>(null);
  // Set when a drag starts, so the click that ends it does not add the item a second time.
  const dragged = useRef(false);

  const { data: items } = useLiveQuery({
    query: (q) => q.from({ item: decorations }).where(({ item }) => eq(item.page, pageId)),
  });
  const { data: imported } = useLiveQuery({
    query: (q) => q.from({ asset: assets }).orderBy(({ asset }) => asset.createdAt, 'desc'),
  });

  const selected = items.find((item) => item.id === selectedId);
  const top = Math.max(0, ...items.map((item) => item.z));
  const bottom = Math.min(0, ...items.map((item) => item.z));

  function add(pick: TrayPick, centre?: Point) {
    const id = crypto.randomUUID();
    // Each new one lands a little lower than the last, so they never hide each other exactly.
    const shift = (items.length % 6) * 16;
    const { x, y } = centre ?? { x: PAGE_WIDTH / 2 + shift, y: 360 + shift };
    decorations.insert({
      id,
      page: pageId,
      kind: pick.kind,
      source: pick.source,
      x,
      y,
      width: pick.width,
      height: pick.height,
      rotation: tiltOf(pick.kind),
      z: top + 1,
    });
    onSelect(id);
  }

  function track(next: TrayDrag | null) {
    drag.current = next;
    setGhost(next?.phase === 'dragging' ? next : null);
  }

  function press(event: PointerEvent<HTMLButtonElement>, pick: TrayPick) {
    if (event.button !== 0 || drag.current) return;
    dragged.current = false;
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.setPointerCapture(event.pointerId);
    track({
      phase: 'pressed',
      pointer: event.pointerId,
      pick,
      from: { x: event.clientX, y: event.clientY },
      grab: {
        x: (event.clientX - rect.left) / rect.width,
        y: (event.clientY - rect.top) / rect.height,
      },
    });
  }

  function move(event: PointerEvent) {
    const active = drag.current;
    if (active?.pointer !== event.pointerId) return;
    const at = { x: event.clientX, y: event.clientY };
    if (active.phase === 'dragging') {
      track({ ...active, at });
      return;
    }
    const page = paper.current?.getBoundingClientRect();
    if (!page || Math.hypot(at.x - active.from.x, at.y - active.from.y) < LIFT_DISTANCE) return;
    dragged.current = true;
    track({
      phase: 'dragging',
      pointer: active.pointer,
      pick: active.pick,
      grab: active.grab,
      at,
      scale: page.width / PAGE_WIDTH,
    });
  }

  function release(event: PointerEvent) {
    const active = drag.current;
    if (active?.pointer !== event.pointerId) return;
    track(null);
    if (active.phase !== 'dragging') return;

    const at = { x: event.clientX, y: event.clientY };
    const page = paper.current?.getBoundingClientRect();
    const shelf = tray.current?.getBoundingClientRect();
    if (!page || !shelf || contains(shelf, at)) return;
    const point = pagePointAt(page, at);
    if (!point) return;
    const { pick, grab } = active;
    add(
      pick,
      clampToPage({
        x: point.x + (0.5 - grab.x) * pick.width,
        y: point.y + (0.5 - grab.y) * pick.height,
      }),
    );
  }

  function pickable(pick: TrayPick) {
    const lifted = ghost?.pick.kind === pick.kind && ghost.pick.source === pick.source;
    return {
      'data-pick': '',
      'data-dragging': lifted || undefined,
      onPointerDown: (event: PointerEvent<HTMLButtonElement>) => press(event, pick),
      onPointerMove: move,
      onPointerUp: release,
      onPointerCancel: (event: PointerEvent) => {
        if (drag.current?.pointer === event.pointerId) track(null);
      },
      onClick: (event: MouseEvent) => {
        // A keyboard press has no `detail`, so it always adds.
        if (dragged.current && event.detail > 0) {
          dragged.current = false;
          return;
        }
        add(pick);
      },
    };
  }

  async function onPicked(event: ChangeEvent<HTMLInputElement>, kind: Asset['kind']) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy(true);
    setFailed(false);
    try {
      add(assetPick(await importImage(file, kind)));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  function restack(z: number) {
    if (!selected) return;
    decorations.update(selected.id, (item) => {
      item.z = z;
    });
  }

  return (
    <section ref={tray} className="tray" aria-label="Décorer la page">
      <div className="tray-bar">
        <div className="tray-tabs" role="tablist" aria-label="Quoi ajouter">
          {TABS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              className="tray-tab"
              aria-selected={tab === entry.id}
              onClick={() => onTab(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </div>
        {selected && (
          <div className="tray-actions">
            <button type="button" className="tray-action" onClick={() => restack(top + 1)}>
              Devant
            </button>
            <button type="button" className="tray-action" onClick={() => restack(bottom - 1)}>
              Derrière
            </button>
            <button
              type="button"
              className="tray-action tray-action-remove"
              onClick={() => {
                decorations.delete(selected.id);
                onSelect(null);
              }}
            >
              Retirer
            </button>
          </div>
        )}
        <button type="button" className="button tray-done" onClick={onDone}>
          Terminé
        </button>
      </div>

      {tab === 'stickers' && making && (
        <StickerMaker onKeep={(asset) => add(assetPick(asset))} onClose={() => setMaking(false)} />
      )}

      <div className="tray-shelf">
        {tab === 'stickers' && (
          <>
            <ImportButton
              label="Importer une image"
              busy={busy}
              onPicked={(event) => void onPicked(event, 'sticker')}
            />
            {canMake && !making && (
              <button
                type="button"
                className="tray-item tray-item-import"
                onClick={() => setMaking(true)}
              >
                <span aria-hidden="true">✦</span>
                Inventer un autocollant
              </button>
            )}
            {imported
              .filter((asset) => asset.kind === 'sticker')
              .map((asset) => (
                <AssetButton key={asset.id} asset={asset} pickable={pickable(assetPick(asset))} />
              ))}
            {STARTER_STICKERS.map((sticker) => (
              <button
                key={sticker.source}
                type="button"
                className="tray-item"
                aria-label={sticker.label}
                {...pickable({
                  kind: 'sticker',
                  source: sticker.source,
                  width: STICKER_SIZE,
                  height: STICKER_SIZE,
                })}
              >
                <img src={sticker.url} alt="" draggable={false} />
              </button>
            ))}
          </>
        )}

        {tab === 'washi' &&
          WASHI.map((tape) => (
            <button
              key={tape.name}
              type="button"
              className="tray-item tray-item-washi"
              aria-label={tape.label}
              {...pickable({ kind: 'washi', source: tape.name, ...WASHI_SIZE })}
            >
              <span className="decor-washi" style={{ background: tape.background }} />
            </button>
          ))}

        {tab === 'photos' && (
          <>
            <ImportButton
              label="Ajouter une photo"
              busy={busy}
              onPicked={(event) => void onPicked(event, 'photo')}
            />
            {imported
              .filter((asset) => asset.kind === 'photo')
              .map((asset) => (
                <AssetButton key={asset.id} asset={asset} pickable={pickable(assetPick(asset))} />
              ))}
          </>
        )}

        {tab === 'draw' && (
          <>
            {INK_COLORS.map((ink) => (
              <button
                key={ink.value}
                type="button"
                className="tray-item tray-item-ink"
                aria-label={ink.label}
                aria-pressed={!pen.eraser && pen.color === ink.value}
                onClick={() => onPen({ ...pen, color: ink.value, eraser: false })}
              >
                <span className="ink-dot" style={{ background: ink.value }} />
              </button>
            ))}
            <span className="tray-gap" />
            {INK_WIDTHS.map((size) => (
              <button
                key={size.value}
                type="button"
                className="tray-item tray-item-ink"
                aria-label={size.label}
                aria-pressed={!pen.eraser && pen.width === size.value}
                onClick={() => onPen({ ...pen, width: size.value, eraser: false })}
              >
                <span
                  className="ink-dot"
                  style={{ width: size.value * 2.5, height: size.value * 2.5 }}
                />
              </button>
            ))}
            <span className="tray-gap" />
            <button
              type="button"
              className="tray-item tray-item-tool"
              aria-pressed={pen.eraser}
              onClick={() => onPen({ ...pen, eraser: !pen.eraser })}
            >
              Gomme
            </button>
            {ERASER_SIZES.map((size) => (
              <button
                key={size.value}
                type="button"
                className="tray-item tray-item-ink"
                aria-label={size.label}
                aria-pressed={pen.eraser && pen.eraserSize === size.value}
                onClick={() => onPen({ ...pen, eraserSize: size.value, eraser: true })}
              >
                <span
                  className="eraser-ring"
                  style={{ width: size.value * 1.5, height: size.value * 1.5 }}
                />
              </button>
            ))}
            <button
              type="button"
              className="tray-item tray-item-tool"
              disabled={!onUndo}
              onClick={onUndo}
            >
              Annuler
            </button>
          </>
        )}

        {tab === 'theme' &&
          THEMES.map((name) => (
            <button
              key={name}
              type="button"
              className="tray-item tray-item-theme"
              data-theme={name}
              aria-pressed={theme === name}
              onClick={() => savePrefs({ theme: name })}
            >
              <span className="theme-swatch" aria-hidden="true" />
              {THEME_LABEL[name]}
            </button>
          ))}
      </div>

      <p className="tray-message" role="alert">
        {failed ? "Cette image n'a pas pu être ajoutée. Essaie avec une autre." : ''}
      </p>
      {ghost && <TrayGhost drag={ghost} />}
    </section>
  );
}

function ImportButton({
  label,
  busy,
  onPicked,
}: {
  label: string;
  busy: boolean;
  onPicked: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className="tray-item tray-item-import"
        disabled={busy}
        onClick={() => input.current?.click()}
      >
        <span aria-hidden="true">＋</span>
        {busy ? 'Un instant…' : label}
      </button>
      <input ref={input} type="file" accept="image/*" hidden onChange={onPicked} />
    </>
  );
}

function AssetButton({ asset, pickable }: { asset: Asset; pickable: ComponentProps<'button'> }) {
  const url = useImageUrl(asset.id);
  return (
    <button
      type="button"
      className="tray-item"
      data-kind={asset.kind}
      aria-label={asset.kind === 'photo' ? 'Ma photo' : 'Mon autocollant'}
      {...pickable}
    >
      {url ? <img src={url} alt="" draggable={false} /> : <span className="decor-waiting" />}
    </button>
  );
}

/** What a dragged item will look like on the page, at the size it will land, under the finger. */
function TrayGhost({ drag }: { drag: Dragging }) {
  const width = drag.pick.width * drag.scale;
  const height = drag.pick.height * drag.scale;
  // Rendered in the body: the tray's backdrop-filter would pin a fixed child to the tray.
  return createPortal(
    <div
      className="decor-item tray-ghost"
      data-kind={drag.pick.kind}
      aria-hidden="true"
      style={{
        left: drag.at.x - drag.grab.x * width,
        top: drag.at.y - drag.grab.y * height,
        width,
        height,
        rotate: `${tiltOf(drag.pick.kind)}deg`,
      }}
    >
      <DecorImage item={drag.pick} />
    </div>,
    document.body,
  );
}
