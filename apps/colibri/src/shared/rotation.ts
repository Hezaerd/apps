import { parseIsoDate, parseOccurrenceKey } from './records.ts';
import type { Chore, IsoDate, MemberId, OccurrenceKey, Weekday } from './records.ts';

const DAY_MS = 86_400_000;
const utcTime = (date: IsoDate): number => Date.parse(`${date}T00:00:00Z`);

export function weekdayOf(date: IsoDate): Weekday {
  return new Date(utcTime(date)).getUTCDay() as Weekday;
}

export function occursOn(chore: Chore, date: IsoDate): boolean {
  const { schedule, start } = chore;
  return (
    schedule.kind === 'days' &&
    date >= start &&
    schedule.days.includes(weekdayOf(date)) &&
    weekIndex(start, date) % schedule.every === 0
  );
}

export function occurrenceIndex(chore: Chore, date: IsoDate, slot = 0): number {
  const { schedule, start } = chore;
  if (schedule.kind !== 'days' || !occursOn(chore, date)) return -1;
  const cycle = cycleIndex(chore, date);
  const first = dayOfWeek(start);
  const current = dayOfWeek(date);
  const skipped = schedule.days.filter((day) => mondayIndex(day) < first).length;
  const elapsed = schedule.days.filter((day) => mondayIndex(day) <= current).length;
  return (cycle * schedule.days.length + elapsed - skipped - 1) * chore.times.length + slot;
}

export function occurrenceKey(choreId: string, date: IsoDate, slot = 0): OccurrenceKey {
  return parseOccurrenceKey(`${choreId}:${date}${slot === 0 ? '' : `:${slot}`}`);
}

/** Whose turn the rotation gives for a scheduled occurrence, before any reassignment. */
export function turnOf(chore: Chore, date: IsoDate, slot = 0): MemberId | null {
  if (chore.rotation.length === 0) return null;
  if (chore.turns === 'week') return weekOwnerOf(chore, date);
  const index = occurrenceIndex(chore, date, slot);
  return index < 0 ? null : chore.rotation[index % chore.rotation.length]!;
}

export function choresOn(chores: readonly Chore[], date: IsoDate): Chore[] {
  return chores
    .filter((chore) => !chore.archived && occursOn(chore, date))
    .toSorted((a, b) => {
      const time = (a.times[0] ?? '24:00').localeCompare(b.times[0] ?? '24:00');
      return time || a.title.localeCompare(b.title, 'fr');
    });
}

export function addDays(date: IsoDate, n: number): IsoDate {
  if (!Number.isSafeInteger(n)) throw new Error('Day offset must be an integer');
  return parseIsoDate(new Date(utcTime(date) + n * DAY_MS).toISOString().slice(0, 10));
}

function sameSchedule(a: Chore['schedule'], b: Chore['schedule']): boolean {
  if (a.kind !== b.kind || a.every !== b.every) return false;
  if (a.kind === 'free' || b.kind === 'free') return true;
  return a.days.length === b.days.length && a.days.every((day) => b.days.includes(day));
}

export function scheduleStart(
  saved: Pick<Chore, 'start' | 'schedule'> | undefined,
  schedule: Chore['schedule'],
  today: IsoDate,
): IsoDate {
  const kept = saved?.start ?? today;
  if (saved && sameSchedule(saved.schedule, schedule)) return kept;
  if (schedule.kind === 'free' || schedule.every === 1 || schedule.days.length === 0) return kept;
  const from = weekdayOf(today);
  return addDays(today, Math.min(...schedule.days.map((day) => (day - from + 7) % 7)));
}

export function weekOf(date: IsoDate): IsoDate[] {
  const monday = addDays(date, -dayOfWeek(date));
  return Array.from({ length: 7 }, (_, day) => addDays(monday, day));
}

const mondayIndex = (day: Weekday): number => (day + 6) % 7;
const dayOfWeek = (date: IsoDate): number => mondayIndex(weekdayOf(date));

function weekIndex(start: IsoDate, date: IsoDate): number {
  const days = (utcTime(date) - utcTime(start)) / DAY_MS;
  return (days + dayOfWeek(start) - dayOfWeek(date)) / 7;
}

function cycleIndex(chore: Pick<Chore, 'start' | 'schedule'>, date: IsoDate): number {
  return Math.floor(weekIndex(chore.start, date) / chore.schedule.every);
}

export function weekOwnerOf(
  chore: Pick<Chore, 'start' | 'schedule' | 'rotation'>,
  date: IsoDate,
): MemberId | null {
  const length = chore.rotation.length;
  if (length === 0) return null;
  return chore.rotation[((cycleIndex(chore, date) % length) + length) % length]!;
}

export function shiftWeekOwner<T extends Pick<Chore, 'start' | 'schedule' | 'rotation'>>(
  chore: T,
  date: IsoDate,
  member: MemberId,
): T {
  const chosen = chore.rotation.indexOf(member);
  if (chosen < 0) throw new Error('Week owner must be in the rotation');
  const length = chore.rotation.length;
  const offset = (((chosen - cycleIndex(chore, date)) % length) + length) % length;
  const shifted = [...chore.rotation.slice(offset), ...chore.rotation.slice(0, offset)];
  return { ...chore, rotation: shifted };
}
