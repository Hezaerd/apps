import { occurrenceOf, occurrencesOn } from './plan.ts';
import type { Household, Occurrence } from './plan.ts';
import type { Chore, IsoDate, Member, MemberId } from './records.ts';
import { occursOn, weekOf, weekOwnerOf } from './rotation.ts';

/** `days` lines up with `weekOf`, Monday first, so a day the chore skips is `undefined`. */
export interface WeekRow {
  chore: Chore;
  days: (Occurrence | undefined)[];
}

export interface RosterLine extends WeekRow {
  owner: MemberId;
}

export interface WeekPlan {
  dates: IsoDate[];
  roster: RosterLine[];
  turns: WeekRow[];
}

const count = (row: WeekRow) => row.days.filter(Boolean).length;

export function weekPlan(household: Household, date: IsoDate, me: MemberId): WeekPlan {
  const dates = weekOf(date);
  const rows = household.chores
    .filter((chore) => !chore.archived)
    .map((chore) => ({
      chore,
      days: dates.map((day) => occurrenceOf(household, chore, day)),
    }))
    .filter((row) => row.days.some(Boolean));

  const roster = rows
    .filter((row) => row.chore.turns === 'week')
    .map((row) => Object.assign(row, { owner: weekOwnerOf(row.chore, dates[0]!)! }))
    .toSorted(
      (a, b) =>
        Number(b.owner === me) - Number(a.owner === me) ||
        a.chore.title.localeCompare(b.chore.title, 'fr'),
    );
  const turns = rows
    .filter((row) => row.chore.turns === 'each')
    .toSorted(
      (a, b) =>
        count(b) - count(a) ||
        (a.chore.time ?? '24:00').localeCompare(b.chore.time ?? '24:00') ||
        a.chore.title.localeCompare(b.chore.title, 'fr'),
    );
  return { dates, roster, turns };
}

export interface Timeline {
  timed: Occurrence[];
  untimed: Occurrence[];
}

export function dayTimeline(household: Household, date: IsoDate): Timeline {
  const all = occurrencesOn(household, date);
  return {
    timed: all.filter((occurrence) => occurrence.chore.time !== undefined),
    untimed: all.filter((occurrence) => occurrence.chore.time === undefined),
  };
}

export function nowIndex(timed: readonly Occurrence[], clock: string): number {
  return timed.filter((occurrence) => occurrence.chore.time! <= clock).length;
}

export function dayOfWeekTurn(chore: Chore, date: IsoDate): { day: number; of: number } {
  const days = weekOf(date).filter((day) => occursOn(chore, day));
  return { day: days.indexOf(date) + 1, of: days.length };
}

export type TurnNote =
  | { kind: 'my-week'; day: number; of: number }
  | { kind: 'their-week' }
  | { kind: 'instead-of'; member: MemberId }
  | undefined;

export function turnNote(occurrence: Occurrence, me: MemberId): TurnNote {
  if (occurrence.assignee !== occurrence.turn) {
    return { kind: 'instead-of', member: occurrence.turn };
  }
  if (occurrence.chore.turns !== 'week') return undefined;
  if (occurrence.assignee !== me) return { kind: 'their-week' };
  return { kind: 'my-week', ...dayOfWeekTurn(occurrence.chore, occurrence.date) };
}

const first = (member: Member) => [...member.name][0]!.toLocaleUpperCase('fr');

export function memberMarks(members: readonly Member[]): Map<MemberId, string> {
  const shared = new Set(
    members.map(first).filter((letter, index, letters) => letters.indexOf(letter) !== index),
  );
  return new Map(
    members.map((member) => {
      const letters = [...member.name];
      const mark = shared.has(first(member))
        ? first(member) + (letters[1] ?? '').toLocaleLowerCase('fr')
        : first(member);
      return [member.id, mark];
    }),
  );
}
