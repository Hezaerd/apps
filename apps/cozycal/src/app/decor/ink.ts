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

export const ERASER_SIZES = [
  { value: 6, label: 'Petite gomme' },
  { value: 12, label: 'Gomme moyenne' },
  { value: 24, label: 'Grande gomme' },
] as const;

export interface Pen {
  color: string;
  width: number;
  eraser: boolean;
  eraserSize: number;
}

export const DEFAULT_PEN: Pen = {
  color: INK_COLORS[0].value,
  width: 4,
  eraser: false,
  eraserSize: 12,
};

/** Points closer than this to the previous one add nothing visible and are skipped. */
const MIN_STEP = 1.2;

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

/** What is left of a stroke after the eraser at `at`: null when it missed, `[]` when nothing is. */
export function eraseStroke(
  points: number[],
  width: number,
  at: Point,
  radius: number,
): number[][] | null {
  const reach = radius + width / 2;
  if (points.length === 2) {
    return Math.hypot(points[0]! - at.x, points[1]! - at.y) <= reach ? [] : null;
  }

  const pieces: number[][] = [];
  let piece: number[] = [];
  let length = 0;
  let touched = false;

  function finish() {
    if (piece.length >= 4 && length >= 1) pieces.push(piece);
    piece = [];
    length = 0;
  }

  for (let index = 2; index < points.length; index += 2) {
    const x = points[index - 2]!;
    const y = points[index - 1]!;
    const dx = points[index]! - x;
    const dy = points[index + 1]! - y;
    const a = dx * dx + dy * dy;
    if (a === 0) {
      if (Math.hypot(x - at.x, y - at.y) <= reach) {
        touched = true;
        finish();
      }
      continue;
    }
    const b = 2 * ((x - at.x) * dx + (y - at.y) * dy);
    const c = (x - at.x) ** 2 + (y - at.y) ** 2 - reach * reach;
    const discriminant = b * b - 4 * a * c;
    const cuts = [0, 1];
    if (discriminant > 0) {
      const root = Math.sqrt(discriminant);
      for (const t of [(-b - root) / (2 * a), (-b + root) / (2 * a)]) {
        if (t > 0 && t < 1) cuts.push(t);
      }
    }
    cuts.sort((left, right) => left - right);
    for (let cut = 1; cut < cuts.length; cut++) {
      const start = cuts[cut - 1]!;
      const end = cuts[cut]!;
      const middle = (start + end) / 2;
      if (Math.hypot(x + dx * middle - at.x, y + dy * middle - at.y) < reach) {
        touched = true;
        finish();
      } else {
        if (piece.length === 0) piece.push(tidy(x + dx * start), tidy(y + dy * start));
        const endX = tidy(x + dx * end);
        const endY = tidy(y + dy * end);
        length += Math.hypot(endX - piece.at(-2)!, endY - piece.at(-1)!);
        piece.push(endX, endY);
      }
    }
  }
  finish();
  return touched ? pieces : null;
}

export function eraserSweep(from: Point, to: Point, radius: number): Point[] {
  const steps = Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / (radius / 2));
  return Array.from({ length: steps }, (_, index) => {
    if (index === steps - 1) return to;
    const t = (index + 1) / steps;
    return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
  });
}
