import { parseIsoDate, parseOccurrenceKey } from './records.ts';
import type {
  Chore,
  Clock,
  Completion,
  IsoDate,
  MemberId,
  OccurrenceKey,
  Override,
} from './records.ts';
import { choresOn, occurrenceKey, occursOn, turnOf } from './rotation.ts';

export interface Household {
  chores: readonly Chore[];
  overrides: ReadonlyMap<OccurrenceKey, Override>;
  completions: ReadonlyMap<OccurrenceKey, Completion>;
}

export interface Occurrence {
  chore: Chore;
  date: IsoDate;
  slot: number;
  time: Clock | null;
  key: OccurrenceKey;
  /** The member the rotation gives, before any swap. */
  turn: MemberId | null;
  /** The member named by an override if there is one, otherwise `turn`. */
  assignee: MemberId | null;
  override: Override | undefined;
  completion: Completion | undefined;
}

export function byKey<Row extends { key: OccurrenceKey }>(
  rows: Iterable<Row>,
): Map<OccurrenceKey, Row> {
  return new Map(Array.from(rows, (row) => [row.key, row]));
}

export function dateOfKey(key: OccurrenceKey): IsoDate {
  return parseIsoDate(parseOccurrenceKey(key).split(':')[1]!);
}

export function choreIdOfKey(key: OccurrenceKey): string {
  return parseOccurrenceKey(key).split(':')[0]!;
}

export function slotOfKey(key: OccurrenceKey): number {
  return Number(parseOccurrenceKey(key).split(':')[2] ?? 0);
}

export function occurrenceOf(
  household: Household,
  chore: Chore,
  date: IsoDate,
  slot = 0,
): Occurrence | undefined {
  if (!Number.isInteger(slot) || slot < 0 || slot >= chore.times.length || !occursOn(chore, date))
    return undefined;
  const turn = turnOf(chore, date, slot);
  const key = occurrenceKey(chore.id, date, slot);
  const override = household.overrides.get(key);
  return {
    chore,
    date,
    slot,
    time: chore.times[slot]!,
    key,
    turn,
    assignee: override?.assignee ?? turn,
    override,
    completion: household.completions.get(key),
  };
}

/** The occurrence a key names, archived chores included, so an open sheet keeps its chore. */
export function occurrenceAt(household: Household, key: OccurrenceKey): Occurrence | undefined {
  const id = choreIdOfKey(key);
  const chore = household.chores.find((candidate) => candidate.id === id);
  return chore && occurrenceOf(household, chore, dateOfKey(key), slotOfKey(key));
}

export function occurrencesOn(household: Household, date: IsoDate): Occurrence[] {
  return choresOn(household.chores, date)
    .flatMap((chore) =>
      chore.times.flatMap((_, slot) => occurrenceOf(household, chore, date, slot) ?? []),
    )
    .toSorted(
      (a, b) =>
        (a.time ?? '24:00').localeCompare(b.time ?? '24:00') ||
        a.chore.title.localeCompare(b.chore.title, 'fr') ||
        a.slot - b.slot,
    );
}

/** A past occurrence nobody ticked is `late`, which the week shows as forgotten. */
export function occurrenceState(occurrence: Occurrence, today: IsoDate): 'done' | 'late' | 'open' {
  if (occurrence.completion) return 'done';
  return occurrence.date < today ? 'late' : 'open';
}

const pad = (value: number) => String(value).padStart(2, '0');

/** The calendar date on the device's clock, which is the household's day. */
export function localDate(now: Date): IsoDate {
  return parseIsoDate(`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`);
}

export function localClock(now: Date): string {
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
}
