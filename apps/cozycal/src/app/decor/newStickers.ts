import { stickerSvg } from '../../shared/stickers.ts';
import type { StickerDrawing, StickerFailure } from '../../shared/stickers.ts';
import type { Asset } from '../data/db.ts';
import { STICKER_MAX, importImage } from './images.ts';

/** The server's reasons, plus the two that are found on this side. */
export type DrawFailure = StickerFailure | 'signed_out' | 'offline';

export type Drawn = { ok: true; drawings: StickerDrawing[] } | { ok: false; why: DrawFailure };

/** Asks the server to draw a few stickers from the user's words. Never throws. */
export async function drawStickers(prompt: string): Promise<Drawn> {
  let response: Response;
  try {
    response = await fetch('/api/stickers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt }),
    });
  } catch {
    return { ok: false, why: 'offline' };
  }
  if (response.status === 401) return { ok: false, why: 'signed_out' };
  const body = (await response.json().catch(() => null)) as {
    stickers?: StickerDrawing[];
    error?: StickerFailure;
  } | null;
  if (response.ok && body?.stickers) return { ok: true, drawings: body.stickers };
  return { ok: false, why: body?.error ?? 'unavailable' };
}

/**
 * Turns a drawing into one of the user's own stickers. From here on it is an imported image like any
 * other: kept on the device, sent to the server and shared with the user's other devices.
 */
export function keepSticker(drawing: StickerDrawing): Promise<Asset> {
  const svg = new Blob([stickerSvg(drawing, STICKER_MAX)], { type: 'image/svg+xml' });
  return importImage(svg, 'sticker');
}
