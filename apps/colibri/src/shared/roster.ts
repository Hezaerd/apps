import type { Occurrence } from './plan.ts';
import type { Chore, IsoDate, Member, MemberId } from './records.ts';
import { occursOn, weekOf } from './rotation.ts';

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
  if (occurrence.turn === null) return undefined;
  if (occurrence.assignee !== occurrence.turn) {
    return { kind: 'instead-of', member: occurrence.turn };
  }
  if (occurrence.chore.turns !== 'week' || occurrence.chore.rotation.length < 2) return undefined;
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
