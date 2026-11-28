import { occurrenceAt, occurrenceDay } from './plan.ts';
import type { Occurrence } from './plan.ts';
import { parseOccurrenceKey } from './records.ts';
import type { MemberId, Nudge } from './records.ts';
import { dayIn, minuteIn, zonedTime } from './reminders.ts';
import type { Push, ReminderHousehold } from './reminders.ts';
import { addDays } from './rotation.ts';

/** One « Relancer » per occurrence and hour, whoever sends it. */
export const NUDGE_COOLDOWN_MS = 60 * 60_000;

const QUIET_FROM = 22 * 60;
const QUIET_UNTIL_HOUR = 7;

export function isQuietHour(now: number, timeZone: string): boolean {
  const minute = minuteIn(now, timeZone);
  return minute >= QUIET_FROM || minute < QUIET_UNTIL_HOUR * 60;
}

export function afterQuietHours(at: number, timeZone: string): number {
  if (!isQuietHour(at, timeZone)) return at;
  const day = dayIn(at, timeZone);
  const morning = `${String(QUIET_UNTIL_HOUR).padStart(2, '0')}:00`;
  const today = zonedTime(day, morning, timeZone);
  return at < today ? today : zonedTime(addDays(day, 1), morning, timeZone);
}

export type NudgeRefusal =
  | { code: 'unknown_occurrence' }
  | { code: 'done' }
  | { code: 'unassigned' }
  | { code: 'self' }
  | { code: 'no_devices' }
  | { code: 'quiet_hours' }
  | { code: 'not_today' }
  | { code: 'cooldown'; until: number };

export type NudgeDecision = { ok: true; nudge: Nudge; push: Push } | ({ ok: false } & NudgeRefusal);

export interface NudgeRequest {
  key: string;
  from: MemberId;
  now: number;
  timeZone: string;
  /** Members with at least one device that takes notifications. */
  reachable: ReadonlySet<MemberId>;
  /** The latest nudge of this occurrence, if any. */
  last: Nudge | undefined;
}

function occurrenceNamed(home: ReminderHousehold, key: string): Occurrence | undefined {
  try {
    return occurrenceAt(home, parseOccurrenceKey(key));
  } catch {
    return undefined;
  }
}

export function decideNudge(home: ReminderHousehold, request: NudgeRequest): NudgeDecision {
  const occurrence = occurrenceNamed(home, request.key);
  if (!occurrence || occurrence.chore.archived) return { ok: false, code: 'unknown_occurrence' };
  if (occurrence.completion) return { ok: false, code: 'done' };
  const to = occurrence.assignee;
  if (to === null) return { ok: false, code: 'unassigned' };
  if (to === request.from) return { ok: false, code: 'self' };
  if (!request.reachable.has(to)) return { ok: false, code: 'no_devices' };
  if (isQuietHour(request.now, request.timeZone)) return { ok: false, code: 'quiet_hours' };
  const today = dayIn(request.now, request.timeZone);
  if (occurrenceDay(occurrence, today) !== today) return { ok: false, code: 'not_today' };
  const until = (request.last?.at ?? -Infinity) + NUDGE_COOLDOWN_MS;
  if (request.now < until) return { ok: false, code: 'cooldown', until };

  const sender = home.members.find((member) => member.id === request.from)?.name ?? "Quelqu'un";
  return {
    ok: true,
    nudge: { key: occurrence.key, from: request.from, to, at: request.now },
    push: {
      title: `${occurrence.chore.emoji} ${occurrence.chore.title}`,
      body: `${sender} te relance`,
      url: `/?open=${encodeURIComponent(occurrence.key)}`,
    },
  };
}
