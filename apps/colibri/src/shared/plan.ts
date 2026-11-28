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
import { addDays, occurrenceKey, occursOn, turnOf } from './rotation.ts';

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

function* completionsOf(chore: Chore, completions: Iterable<Completion>): Iterable<Completion> {
  const prefix = `${chore.id}:`;
  for (const completion of completions) {
    if (completion.key.startsWith(prefix)) yield completion;
  }
}

export function freeDueDate(chore: Chore, completions: Iterable<Completion>): IsoDate {
  let latest: { keyDate: IsoDate; doneDay: IsoDate } | undefined;
  for (const completion of completionsOf(chore, completions)) {
    const keyDate = dateOfKey(completion.key);
    const doneDay = completion.on ?? keyDate;
    if (
      latest === undefined ||
      keyDate > latest.keyDate ||
      (keyDate === latest.keyDate && doneDay > latest.doneDay)
    ) {
      latest = { keyDate, doneDay };
    }
  }
  if (!latest) return chore.start;
  const due = addDays(latest.doneDay, 7 * chore.schedule.every);
  return due > latest.keyDate ? due : addDays(latest.keyDate, 1);
}

export function occurrenceOf(
  household: Household,
  chore: Chore,
  date: IsoDate,
  slot = 0,
): Occurrence | undefined {
  if (!Number.isInteger(slot) || slot < 0 || slot > 3) return undefined;
  const key = occurrenceKey(chore.id, date, slot);
  const completion = household.completions.get(key);
  let turn: MemberId | null;
  if (chore.schedule.kind === 'free') {
    if (!completion && (slot !== 0 || date !== freeDueDate(chore, household.completions.values())))
      return undefined;
    let index = 0;
    for (const row of completionsOf(chore, household.completions.values())) {
      if (dateOfKey(row.key) < date) index += 1;
    }
    turn = chore.rotation[index % chore.rotation.length] ?? null;
  } else {
    if (slot >= chore.times.length || !occursOn(chore, date)) return undefined;
    turn = turnOf(chore, date, slot);
  }
  const override = household.overrides.get(key);
  return {
    chore,
    date,
    slot,
    time: chore.times[slot] ?? null,
    key,
    turn,
    assignee: override?.assignee ?? turn,
    override,
    completion,
  };
}

/** The occurrence a key names, archived chores included, so an open sheet keeps its chore. */
export function occurrenceAt(household: Household, key: OccurrenceKey): Occurrence | undefined {
  const id = choreIdOfKey(key);
  const chore = household.chores.find((candidate) => candidate.id === id);
  return chore && occurrenceOf(household, chore, dateOfKey(key), slotOfKey(key));
}

export function occurrenceDay(occurrence: Occurrence, today: IsoDate): IsoDate {
  const { chore, date, completion } = occurrence;
  if (chore.schedule.kind === 'days') return date;
  if (completion) return completion.on ?? date;
  return date < today ? today : date;
}

export function occurrencesOn(household: Household, date: IsoDate, today: IsoDate): Occurrence[] {
  const rows: Occurrence[] = [];
  for (const chore of household.chores) {
    if (chore.archived) continue;
    if (chore.schedule.kind === 'days') {
      if (!occursOn(chore, date)) continue;
      for (const slot of chore.times.keys()) rows.push(occurrenceOf(household, chore, date, slot)!);
      continue;
    }

    if (date >= today) {
      const due = freeDueDate(chore, household.completions.values());
      if (due === date || (date === today && due < today)) {
        rows.push(occurrenceOf(household, chore, due)!);
      }
    }
    for (const completion of completionsOf(chore, household.completions.values())) {
      const keyDate = dateOfKey(completion.key);
      if ((completion.on ?? keyDate) === date) {
        rows.push(occurrenceOf(household, chore, keyDate, slotOfKey(completion.key))!);
      }
    }
  }
  return rows.toSorted(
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
