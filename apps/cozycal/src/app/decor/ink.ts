import type { Point } from './geometry.ts';

export const INK_COLORS = [
  { value: '#4a3540', label: 'Encre' },
  { value: '#d9578c', label: 'Rose' },
  { value: '#8a63d2', label: 'Lilas' },
  { value: '#3c9a6c', label: 'Menthe' },
  { value: '#3b82c4', label: 'Bleu' },
  { value: '#e0a030', label: 'Miel' },
] as const;

export const INK_WIDTHS = [
  { value: 2, label: 'Fin' },
  { value: 4, label: 'Moyen' },
  { value: 8, label: 'Épais' },
] as const;

export interface Pen {
  color: string;
  width: number;
  eraser: boolean;
}

export const DEFAULT_PEN: Pen = { color: INK_COLORS[0].value, width: 4, eraser: false };

/** Points closer than this to the previous one add nothing visible and are skipped. */
const MIN_STEP = 1.2;
const ERASER_RADIUS = 12;

const tidy = (value: number) => Math.round(value * 10) / 10;

/** Adds a point to a stroke stored as a flat list `[x0, y0, x1, y1, …]`. */
export function extendStroke(points: number[], point: Point): number[] {
  const lastX = points.at(-2);
  const lastY = points.at(-1);
  if (
    lastX !== undefined &&
    lastY !== undefined &&
    Math.hypot(point.x - lastX, point.y - lastY) < MIN_STEP
  ) {
    return points;
  }
  return [...points, tidy(point.x), tidy(point.y)];
}

/**
 * The SVG path of a stroke. Each recorded point becomes the control point of a curve ending
 * halfway to the next, which rounds the corners a fast hand leaves between samples.
 */
export function strokePath(points: number[]): string {
  const [x0, y0] = points;
  if (x0 === undefined || y0 === undefined) return '';
  // A tap leaves a single point: draw it as a dot.
  if (points.length < 4) return `M${x0} ${y0}l0 0`;

  let path = `M${x0} ${y0}`;
  for (let index = 2; index < points.length - 2; index += 2) {
    const x = points[index] ?? 0;
    const y = points[index + 1] ?? 0;
    const nextX = points[index + 2] ?? x;
    const nextY = points[index + 3] ?? y;
    path += `Q${x} ${y} ${tidy((x + nextX) / 2)} ${tidy((y + nextY) / 2)}`;
  }
  return `${path}L${points.at(-2)} ${points.at(-1)}`;
}

/** True when the eraser, held at `point`, touches the stroke. */
export function eraserTouches(points: number[], width: number, point: Point): boolean {
  const reach = ERASER_RADIUS + width / 2;
  for (let index = 0; index < points.length; index += 2) {
    const x = points[index] ?? 0;
    const y = points[index + 1] ?? 0;
    if (Math.hypot(point.x - x, point.y - y) <= reach) return true;
  }
  return false;
}
