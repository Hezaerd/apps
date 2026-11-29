import { STARTERS, stickerSvg } from '../../shared/stickers.ts';
import type { StickerDrawing } from '../../shared/stickers.ts';

const PREFIX = 'builtin:';

export interface Sticker {
  /** What a decoration stores as its `source`. */
  source: string;
  label: string;
  url: string;
}

/** An address that shows a drawing, with no file behind it. */
export const drawingUrl = (drawing: StickerDrawing): string =>
  `data:image/svg+xml,${encodeURIComponent(stickerSvg(drawing))}`;

export const STARTER_STICKERS: Sticker[] = STARTERS.map((starter) => ({
  source: `${PREFIX}${starter.name}`,
  label: starter.label,
  url: drawingUrl(starter),
}));

const bySource = new Map(STARTER_STICKERS.map((sticker) => [sticker.source, sticker]));

export const isStarter = (source: string): boolean => source.startsWith(PREFIX);

export const starterSticker = (source: string): Sticker | undefined => bySource.get(source);
