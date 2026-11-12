import { eq, useLiveQuery } from '@tanstack/react-db';
import { useRef, useState } from 'react';
import type { ChangeEvent } from 'react';

import { THEMES, assets, decorations } from '../data/db.ts';
import type { Asset, Decoration } from '../data/db.ts';
import { savePrefs, usePrefs } from '../data/prefs.ts';
import { PAGE_WIDTH } from './geometry.ts';
import { importImage, useImageUrl } from './images.ts';
import { ERASER_SIZES, INK_COLORS, INK_WIDTHS } from './ink.ts';
import type { Pen } from './ink.ts';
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

interface DecorTrayProps {
  pageId: string;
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
  const { theme } = usePrefs();

  const { data: items } = useLiveQuery({
    query: (q) => q.from({ item: decorations }).where(({ item }) => eq(item.page, pageId)),
  });
  const { data: imported } = useLiveQuery({
    query: (q) => q.from({ asset: assets }).orderBy(({ asset }) => asset.createdAt, 'desc'),
  });

  const selected = items.find((item) => item.id === selectedId);
  const top = Math.max(0, ...items.map((item) => item.z));
  const bottom = Math.min(0, ...items.map((item) => item.z));

  function add(kind: Decoration['kind'], source: string, width: number, height: number) {
    const id = crypto.randomUUID();
    // Each new one lands a little lower than the last, so they never hide each other exactly.
    const shift = (items.length % 6) * 16;
    decorations.insert({
      id,
      page: pageId,
      kind,
      source,
      x: PAGE_WIDTH / 2 + shift,
      y: 360 + shift,
      width,
      height,
      rotation: kind === 'washi' ? -4 : 0,
      z: top + 1,
    });
    onSelect(id);
  }

  function addAsset(asset: Asset) {
    const width = asset.kind === 'photo' ? PHOTO_WIDTH : STICKER_SIZE;
    add(asset.kind, asset.id, width, (width * asset.height) / asset.width);
  }

  async function onPicked(event: ChangeEvent<HTMLInputElement>, kind: Asset['kind']) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy(true);
    setFailed(false);
    try {
      addAsset(await importImage(file, kind));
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
    <section className="tray" aria-label="Décorer la page">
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

      <div className="tray-shelf">
        {tab === 'stickers' && (
          <>
            <ImportButton
              label="Importer une image"
              busy={busy}
              onPicked={(event) => void onPicked(event, 'sticker')}
            />
            {imported
              .filter((asset) => asset.kind === 'sticker')
              .map((asset) => (
                <AssetButton key={asset.id} asset={asset} onAdd={addAsset} />
              ))}
            {STARTER_STICKERS.map((sticker) => (
              <button
                key={sticker.source}
                type="button"
                className="tray-item"
                aria-label={sticker.label}
                onClick={() => add('sticker', sticker.source, STICKER_SIZE, STICKER_SIZE)}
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
              onClick={() => add('washi', tape.name, WASHI_SIZE.width, WASHI_SIZE.height)}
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
                <AssetButton key={asset.id} asset={asset} onAdd={addAsset} />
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

function AssetButton({ asset, onAdd }: { asset: Asset; onAdd: (asset: Asset) => void }) {
  const url = useImageUrl(asset.id);
  return (
    <button
      type="button"
      className="tray-item"
      data-kind={asset.kind}
      aria-label={asset.kind === 'photo' ? 'Ma photo' : 'Mon autocollant'}
      onClick={() => onAdd(asset)}
    >
      {url ? <img src={url} alt="" draggable={false} /> : <span className="decor-waiting" />}
    </button>
  );
}
