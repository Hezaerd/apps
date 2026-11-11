/** Minutes since local midnight. */
export type Minutes = number;

export const DAY_START: Minutes = 7 * 60;
export const DAY_END: Minutes = 22 * 60;
/** The part of the day shown on the schedule. They can change it in the settings. */
export interface Hours {
  start: Minutes;
  end: Minutes;
}

export const DEFAULT_HOURS: Hours = { start: DAY_START, end: DAY_END };

export const SNAP: Minutes = 15;
export const MIN_BLOCK: Minutes = 15;

export function snap(value: number, step: Minutes = SNAP): Minutes {
  return Math.round(value / step) * step;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** `9 h`, `9 h 30` */
export function formatTime(minutes: Minutes): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${String(rest).padStart(2, '0')}`;
}

/** `45 min`, `1 h`, `1 h 30` */
export function formatDuration(minutes: Minutes): string {
  if (minutes < 60) return `${minutes} min`;
  return formatTime(minutes);
}

/** Moves a block by `delta` minutes, keeping its length and staying inside the visible day. */
export function moveRange(
  start: Minutes,
  end: Minutes,
  delta: number,
  hours: Hours = DEFAULT_HOURS,
): { start: Minutes; end: Minutes } {
  const length = end - start;
  const nextStart = clamp(snap(start + delta), hours.start, hours.end - length);
  return { start: nextStart, end: nextStart + length };
}

/** Moves a block's end by `delta` minutes, keeping at least the minimum length. */
export function resizeRange(
  start: Minutes,
  end: Minutes,
  delta: number,
  hours: Hours = DEFAULT_HOURS,
): { start: Minutes; end: Minutes } {
  return { start, end: clamp(snap(end + delta), start + MIN_BLOCK, hours.end) };
}

export function timeOptions(from: Minutes = DAY_START, to: Minutes = DAY_END): Minutes[] {
  const options: Minutes[] = [];
  for (let minute = from; minute <= to; minute += SNAP) options.push(minute);
  return options;
}

export function minutesNow(now: Date = new Date()): Minutes {
  return now.getHours() * 60 + now.getMinutes();
}
