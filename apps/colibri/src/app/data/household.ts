import { useLiveQuery } from '@tanstack/react-db';

import { byKey, localDate } from '../../shared/plan.ts';
import type { Household, Occurrence } from '../../shared/plan.ts';
import {
  choreSchema,
  completionSchema,
  memberIdSchema,
  overrideSchema,
} from '../../shared/records.ts';
import type { Chore, Member, MemberId, Nudge, OccurrenceKey } from '../../shared/records.ts';
import { memberMarks } from '../../shared/roster.ts';
import type { HomeData } from './db.ts';

export interface HouseholdView extends Household {
  me: MemberId;
  members: Member[];
  memberOf: ReadonlyMap<MemberId, Member>;
  markOf: ReadonlyMap<MemberId, string>;
  nudges: ReadonlyMap<OccurrenceKey, Nudge>;
  ready: boolean;
}

export function useHousehold(data: HomeData, userId: string): HouseholdView {
  const members = useLiveQuery(data.members);
  const chores = useLiveQuery(data.chores);
  const overrides = useLiveQuery(data.overrides);
  const completions = useLiveQuery(data.completions);
  const nudges = useLiveQuery(data.nudges);
  const sorted = members.data.toSorted((a, b) => a.name.localeCompare(b.name, 'fr'));
  return {
    me: memberIdSchema.parse(userId),
    members: sorted,
    memberOf: new Map(sorted.map((member) => [member.id, member])),
    markOf: memberMarks(sorted),
    chores: chores.data.map((chore) => choreSchema.parse(chore)),
    overrides: byKey(overrides.data),
    completions: byKey(completions.data),
    nudges: byKey(nudges.data),
    ready: members.isReady && chores.isReady && overrides.isReady && completions.isReady,
  };
}

/*
 * Every write is parsed first: the server refuses a row that fails its schema and sends back its
 * own version, which would silently undo the change on this device.
 */

export function toggleDone(data: HomeData, occurrence: Occurrence, me: MemberId): void {
  if (occurrence.completion) {
    data.completions.delete(occurrence.key);
    return;
  }
  const now = new Date();
  data.completions.insert(
    completionSchema.parse({ key: occurrence.key, by: me, at: now.getTime(), on: localDate(now) }),
  );
}

export function assign(
  data: HomeData,
  occurrence: Occurrence,
  assignee: MemberId | null,
  me: MemberId,
): void {
  const { key } = occurrence;
  if (assignee === occurrence.turn) {
    if (data.overrides.has(key)) data.overrides.delete(key);
    return;
  }
  const row = overrideSchema.parse({ key, assignee, by: me });
  if (!data.overrides.has(key)) {
    data.overrides.insert(row);
    return;
  }
  data.overrides.update(key, (draft) => {
    draft.assignee = row.assignee;
    draft.by = row.by;
  });
}

export function saveChore(data: HomeData, chore: Chore): void {
  const row = choreSchema.parse(chore);
  if (!data.chores.has(row.id)) {
    data.chores.insert(row);
    return;
  }
  data.chores.update(row.id, (draft) => {
    Object.assign(draft, row);
    const legacy = draft as Chore & { days?: unknown; time?: unknown };
    delete legacy.days;
    delete legacy.time;
  });
}

/** Only the chore row goes: its completions, overrides and nudges stay, so undoing brings them back. */
export function deleteChore(data: HomeData, id: string): void {
  if (data.chores.has(id)) data.chores.delete(id);
}
