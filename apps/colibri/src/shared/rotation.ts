import { parseIsoDate, parseOccurrenceKey } from './records.ts';
import type { Chore, IsoDate, MemberId, OccurrenceKey, Override, Weekday } from './records.ts';

const DAY_MS = 86_400_000;
const utcTime = (date: IsoDate): number => Date.parse(`${date}T00:00:00Z`);

export function weekdayOf(date: IsoDate): Weekday {
  return new Date(utcTime(date)).getUTCDay() as Weekday;
}

export function occursOn(chore: Chore, date: IsoDate): boolean {
  return date >= chore.start && chore.days.includes(weekdayOf(date));
}

export function occurrenceIndex(chore: Chore, date: IsoDate, slot = 0): number {
  if (!occursOn(chore, date)) return -1;
  const elapsed = (utcTime(date) - utcTime(chore.start)) / DAY_MS;
  const weeks = Math.floor(elapsed / 7);
  const remainder = elapsed % 7;
  const startDay = weekdayOf(chore.start);
  const days = [...new Set(chore.days)];
  const partial = days.filter((day) => (day - startDay + 7) % 7 <= remainder).length;
  return (weeks * days.length + partial - 1) * chore.times.length + slot;
}

export function occurrenceKey(choreId: string, date: IsoDate, slot = 0): OccurrenceKey {
  return parseOccurrenceKey(`${choreId}:${date}${slot === 0 ? '' : `:${slot}`}`);
}

/** Whose turn the rotation gives on `date`, before any swap. */
export function turnOf(chore: Chore, date: IsoDate, slot = 0): MemberId | undefined {
  if (!Number.isInteger(slot) || slot < 0 || slot >= chore.times.length || !occursOn(chore, date))
    return undefined;
  if (chore.turns === 'week') return weekOwnerOf(chore, date);
  const index = occurrenceIndex(chore, date, slot);
  return chore.rotation[index % chore.rotation.length];
}

export function assigneeOf(
  chore: Chore,
  date: IsoDate,
  overrides: ReadonlyMap<OccurrenceKey, Override>,
  slot = 0,
): MemberId | undefined {
  const turn = turnOf(chore, date, slot);
  if (turn === undefined) return undefined;
  return overrides.get(occurrenceKey(chore.id, date, slot))?.assignee ?? turn;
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

export function weekOf(date: IsoDate): IsoDate[] {
  const monday = addDays(date, -((weekdayOf(date) + 6) % 7));
  return Array.from({ length: 7 }, (_, day) => addDays(monday, day));
}

/** The ISO 8601 week number, which French calendars print. */
export function isoWeek(date: IsoDate): number {
  const thursday = addDays(weekOf(date)[0]!, 3);
  const firstThursday = addDays(weekOf(parseIsoDate(`${thursday.slice(0, 4)}-01-04`))[0]!, 3);
  return (utcTime(thursday) - utcTime(firstThursday)) / (7 * DAY_MS) + 1;
}

function weekIndex(chore: Pick<Chore, 'start'>, date: IsoDate): number {
  return (utcTime(weekOf(date)[0]!) - utcTime(weekOf(chore.start)[0]!)) / (7 * DAY_MS);
}

export function weekOwnerOf(
  chore: Pick<Chore, 'start' | 'rotation'>,
  date: IsoDate,
): MemberId | undefined {
  const length = chore.rotation.length;
  return chore.rotation[((weekIndex(chore, date) % length) + length) % length];
}

export function shiftWeekOwner<T extends Pick<Chore, 'start' | 'rotation'>>(
  chore: T,
  date: IsoDate,
  member: MemberId,
): T {
  const chosen = chore.rotation.indexOf(member);
  if (chosen < 0) throw new Error('Week owner must be in the rotation');
  const length = chore.rotation.length;
  const offset = (((chosen - weekIndex(chore, date)) % length) + length) % length;
  const shifted = [...chore.rotation.slice(offset), ...chore.rotation.slice(0, offset)];
  return { ...chore, rotation: [shifted[0]!, ...shifted.slice(1)] };
}
