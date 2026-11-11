import type { Minutes } from './time.ts';

/** The timing fields of a study session. All values are epoch milliseconds. */
export interface SessionClock {
  startedAt: number;
  endedAt: number | null;
  pausedAt: number | null;
  pausedMs: number;
  targetEnd: number | null;
}

/** Time actually spent studying: pauses are left out. */
export function studiedMs(clock: SessionClock, now: number): number {
  const until = clock.endedAt ?? clock.pausedAt ?? now;
  return Math.max(0, until - clock.startedAt - clock.pausedMs);
}

/**
 * Time left until the planned end, negative once it has passed. The planned end is a wall-clock
 * time, so a pause does not push it back. Null for a free session.
 */
export function remainingMs(clock: SessionClock, now: number): number | null {
  return clock.targetEnd === null ? null : clock.targetEnd - now;
}

/** How far through the planned slot the clock is, from 0 to 1. Null for a free session. */
export function progress(clock: SessionClock, now: number): number | null {
  if (clock.targetEnd === null) return null;
  const total = clock.targetEnd - clock.startedAt;
  if (total <= 0) return 1;
  return Math.min(1, Math.max(0, (now - clock.startedAt) / total));
}

/** `22:48`, `1:05:09` */
export function formatClock(ms: number): string {
  const total = Math.floor(Math.abs(ms) / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** Whole minutes studied, for totals such as `1 h 25`. */
export function toMinutes(ms: number): Minutes {
  return Math.round(ms / 60_000);
}

interface Slot {
  start: Minutes;
  end: Minutes;
}

/** The block happening now if there is one, otherwise the next one today. */
export function pickNow<T extends Slot>(
  blocks: readonly T[],
  now: Minutes,
): { kind: 'current' | 'next'; block: T } | null {
  const sorted = blocks.toSorted((a, b) => a.start - b.start);
  const current = sorted.find((block) => block.start <= now && now < block.end);
  if (current) return { kind: 'current', block: current };
  const next = sorted.find((block) => block.start > now);
  return next ? { kind: 'next', block: next } : null;
}
