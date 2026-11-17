import { parseIsoDate } from './records.ts';
import type { Chore, Completion, IsoDate, MemberId, OccurrenceKey, Override } from './records.ts';
import { choresOn, occurrenceKey, turnOf } from './rotation.ts';

export interface Household {
  chores: readonly Chore[];
  overrides: ReadonlyMap<OccurrenceKey, Override>;
  completions: ReadonlyMap<OccurrenceKey, Completion>;
}

export interface Occurrence {
  chore: Chore;
  date: IsoDate;
  key: OccurrenceKey;
  /** The member the rotation gives, before any swap. */
  turn: MemberId;
  /** The swapped-in member if there is a swap, otherwise `turn`. */
  assignee: MemberId;
  override: Override | undefined;
  completion: Completion | undefined;
}

export function byKey<Row extends { key: OccurrenceKey }>(
  rows: Iterable<Row>,
): Map<OccurrenceKey, Row> {
  return new Map(Array.from(rows, (row) => [row.key, row]));
}

export function dateOfKey(key: OccurrenceKey): IsoDate {
  return parseIsoDate(key.slice(-10));
}

export function choreIdOfKey(key: OccurrenceKey): string {
  return key.slice(0, -11);
}

export function occurrenceOf(
  household: Household,
  chore: Chore,
  date: IsoDate,
): Occurrence | undefined {
  const turn = turnOf(chore, date);
  if (turn === undefined) return undefined;
  const key = occurrenceKey(chore.id, date);
  const override = household.overrides.get(key);
  return {
    chore,
    date,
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
  return chore && occurrenceOf(household, chore, dateOfKey(key));
}

export function occurrencesOn(household: Household, date: IsoDate): Occurrence[] {
  return choresOn(household.chores, date).flatMap(
    (chore) => occurrenceOf(household, chore, date) ?? [],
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
