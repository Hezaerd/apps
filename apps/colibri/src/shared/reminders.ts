import { freeDueDate, occurrenceOf } from './plan.ts';
import type { Household } from './plan.ts';
import { parseIsoDate } from './records.ts';
import type { IsoDate, Member, MemberId, OccurrenceKey } from './records.ts';
import { addDays, occursOn } from './rotation.ts';

/**
 * The household's clock when it has no zone of its own. Households store the zone of the device
 * that created them; ones created before that kept UTC-4, with no daylight saving time.
 */
export const DEFAULT_ZONE = 'Etc/GMT+4';

/** A reminder that could not go out on time is dropped once it is this late. */
export const STALE_MS = 15 * 60_000;

/** How many cycles to look ahead for a fixed-day reminder, enough to step over a few ticked ones. */
const HORIZON_CYCLES = 8;

export interface ReminderHousehold extends Household {
  members: readonly Member[];
}

/** A push to send, with the fields the service worker shows. */
export interface Push {
  title: string;
  body: string;
  /** Where the app opens when the notification is tapped. */
  url: string;
}

export interface Reminder extends Push {
  /** When to send it, in epoch milliseconds. */
  at: number;
  key: OccurrenceKey;
  to: MemberId;
}

function zoneParts(at: number, timeZone: string): Record<string, number> {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(at);
  return Object.fromEntries(parts.map((part) => [part.type, Number(part.value)]));
}

/** How far a time zone is ahead of UTC at a given instant, in milliseconds. */
function zoneOffset(at: number, timeZone: string): number {
  const {
    year = 0,
    month = 1,
    day = 1,
    hour = 0,
    minute = 0,
    second = 0,
  } = zoneParts(at, timeZone);
  return Date.UTC(year, month - 1, day, hour, minute, second) - Math.floor(at / 1000) * 1000;
}

/** The instant a wall-clock `HH:MM` falls on that day in the zone, so 19:30 stays 19:30 all year. */
export function zonedTime(date: IsoDate, time: string, timeZone: string): number {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  const [hours = 0, minutes = 0] = time.split(':').map(Number);
  const wall = Date.UTC(year, month - 1, day, hours, minutes);
  // The offset can differ on each side of a clock change, so it is looked up twice.
  const guess = wall - zoneOffset(wall, timeZone);
  return wall - zoneOffset(guess, timeZone);
}

const pad = (value: number) => String(value).padStart(2, '0');

export function dayIn(at: number, timeZone: string): IsoDate {
  const { year = 0, month = 1, day = 1 } = zoneParts(at, timeZone);
  return parseIsoDate(`${year}-${pad(month)}-${pad(day)}`);
}

/** Minutes since midnight in the zone. */
export function minuteIn(at: number, timeZone: string): number {
  const { hour = 0, minute = 0 } = zoneParts(at, timeZone);
  return hour * 60 + minute;
}

/**
 * The reminders to send now and when to wake for the next one, or null when none is planned.
 * Each chore with a time and `remind` gives one reminder per occurrence, to whoever holds that
 * turn after swaps, until someone ticks it. A reminder is due once its time has passed since
 * `lastSent`, and dropped once it is more than `STALE_MS` late.
 */
export function planReminders(
  home: ReminderHousehold,
  timeZone: string,
  now: number,
  lastSent: number,
): { due: Reminder[]; next: number | null } {
  const from = Math.max(lastSent, now - STALE_MS);
  const firstDay = addDays(dayIn(from, timeZone), -1);
  const today = dayIn(now, timeZone);
  const members = new Set(home.members.map((member) => member.id));
  const pending: Reminder[] = [];

  for (const chore of home.chores) {
    if (!chore.remind || chore.archived || chore.times.every((time) => time === null)) continue;
    const { schedule } = chore;
    const free = schedule.kind === 'free';
    const start = free
      ? freeDueDate(chore, home.completions.values())
      : chore.start > firstDay
        ? chore.start
        : firstDay;
    if (free && start < today) continue;
    const horizon = free ? 1 : HORIZON_CYCLES * 7 * schedule.every;
    for (const [slot, time] of chore.times.entries()) {
      if (time === null) continue;
      for (let offset = 0; offset < horizon; offset += 1) {
        const day = addDays(start, offset);
        if (!free && !occursOn(chore, day)) continue;
        const at = zonedTime(day, time, timeZone);
        if (at <= from) continue;
        const occurrence = occurrenceOf(home, chore, day, slot);
        if (!occurrence || occurrence.completion) continue;
        const { assignee } = occurrence;
        if (assignee === null || !members.has(assignee)) continue;
        pending.push({
          at,
          key: occurrence.key,
          to: assignee,
          title: `${chore.emoji} ${chore.title}`,
          body: `C'est ton tour · ${time}`,
          url: `/?open=${encodeURIComponent(occurrence.key)}`,
        });
        if (at > now) break;
      }
    }
  }

  const due = pending.filter((reminder) => reminder.at <= now);
  const next = pending.length > 0 ? Math.min(...pending.map((reminder) => reminder.at)) : null;
  return { due, next };
}
