/** A finger position along the swipe axis, with the event time in milliseconds. */
export interface Sample {
  x: number;
  t: number;
}

export type Turn = 'prev' | 'next';

/** Movement under this many pixels is not yet a gesture, so a tap stays a tap. */
export const SLOP_PX = 10;

/** Scroll deceleration per millisecond, as in iOS's normal scroll feel. */
const DECELERATION = 0.998;

/** Only the last moment of the drag says how fast the finger left the page. */
const VELOCITY_WINDOW_MS = 100;

/** Which axis a touch has chosen once it moved past the slop, or null while it has not. */
export function axisOf(dx: number, dy: number): 'x' | 'y' | null {
  if (Math.hypot(dx, dy) < SLOP_PX) return null;
  return Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
}

/** Finger speed in pixels per second at the last sample. */
export function velocityOf(samples: readonly Sample[]): number {
  const last = samples.at(-1);
  if (!last) return 0;
  const first = samples.find((sample) => sample.t >= last.t - VELOCITY_WINDOW_MS) ?? last;
  const elapsed = last.t - first.t;
  return elapsed > 0 ? ((last.x - first.x) / elapsed) * 1000 : 0;
}

/** Where the page would come to rest if it kept gliding after release, like a scroll. */
function projectedOffset(offset: number, velocity: number): number {
  return offset + ((velocity / 1000) * DECELERATION) / (1 - DECELERATION);
}

/**
 * Turns the page when its projected resting place is past half its width, on the side it was
 * dragged to. Pulling left shows the next page, as in a paper agenda.
 */
export function turnOf(offset: number, velocity: number, width: number): Turn | 'stay' {
  const landing = projectedOffset(offset, velocity);
  if (offset < 0 && landing <= -width / 2) return 'next';
  if (offset > 0 && landing >= width / 2) return 'prev';
  return 'stay';
}

/** The way a page id changed, for ids of one view, which sort in time order. Null across views. */
export function turnBetween(from: string, to: string): Turn | null {
  const [fromView] = from.split(':');
  const [toView] = to.split(':');
  if (fromView !== toView || from === to) return null;
  return to > from ? 'next' : 'prev';
}
