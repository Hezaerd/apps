import type { Decoration } from '../data/db.ts';

export const PAGE_WIDTH = 820;
export const PAGE_HEIGHT = 1180;

const MIN_WIDTH = 28;
const MAX_WIDTH = 1400;

export interface Point {
  x: number;
  y: number;
}

/** The part of a decoration that a gesture can change. */
export type Placement = Pick<Decoration, 'x' | 'y' | 'width' | 'height' | 'rotation'>;

export const placementOf = (item: Decoration): Placement => ({
  x: item.x,
  y: item.y,
  width: item.width,
  height: item.height,
  rotation: item.rotation,
});

const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const angle = (a: Point, b: Point) => (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;

/** Keeps the centre on the page, so a decoration can hang over an edge but never be lost. */
function keepOnPage(placement: Placement): Placement {
  return {
    ...placement,
    x: Math.min(PAGE_WIDTH, Math.max(0, placement.x)),
    y: Math.min(PAGE_HEIGHT, Math.max(0, placement.y)),
  };
}

/**
 * Resizes to a new width. Stickers and photos keep their proportions; a washi tape only gets
 * longer or shorter, like cutting a different length off the roll.
 */
function withWidth(start: Placement, width: number, kind: Decoration['kind']): Placement {
  const next = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width));
  const height = kind === 'washi' ? start.height : (start.height * next) / start.width;
  return { ...start, width: next, height };
}

export function moved(start: Placement, from: Point, to: Point): Placement {
  return keepOnPage({ ...start, x: start.x + to.x - from.x, y: start.y + to.y - from.y });
}

/** The handle sits on the right edge: dragging it sets both the size and the angle. */
export function handleDragged(start: Placement, to: Point, kind: Decoration['kind']): Placement {
  const centre = { x: start.x, y: start.y };
  return {
    ...withWidth(start, distance(centre, to) * 2, kind),
    rotation: Math.round(angle(centre, to)),
  };
}

/** Two fingers: spreading them resizes, turning them rotates, moving both moves. */
export function pinched(
  start: Placement,
  from: [Point, Point],
  to: [Point, Point],
  kind: Decoration['kind'],
): Placement {
  const spread = distance(to[0], to[1]) / Math.max(1, distance(from[0], from[1]));
  const middle = (pair: [Point, Point]) => ({
    x: (pair[0].x + pair[1].x) / 2,
    y: (pair[0].y + pair[1].y) / 2,
  });
  const turned = start.rotation + angle(to[0], to[1]) - angle(from[0], from[1]);
  return moved(
    { ...withWidth(start, start.width * spread, kind), rotation: Math.round(turned) },
    middle(from),
    middle(to),
  );
}
