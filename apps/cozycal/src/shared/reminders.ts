/** A block reminder goes out this long before the block starts. */
export const LEAD_MINUTES = 5;

/** A reminder that could not go out on time is dropped once it is this late. */
export const STALE_MS = 15 * 60_000;

export interface Reminder {
  /** When to send it, in epoch milliseconds. */
  at: number;
  title: string;
  body: string;
  /** Where the app opens when they taps the notification. */
  url: string;
}

/** The parts of a planned block that reminders and the calendar need. */
export interface PlannedBlock {
  id: string;
  date: string;
  start: number;
  end: number;
  title: string;
  subjectId: string | null;
  remind?: boolean;
}

export interface RunningSession {
  id: string;
  title: string;
  targetEnd: number | null;
  endedAt: number | null;
  done: boolean;
}

/** How far a time zone is ahead of UTC at a given instant, in milliseconds. */
function zoneOffset(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(instant);
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value);
  const asUtc = Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute'),
    part('second'),
  );
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * The instant of a wall-clock time in their time zone. Blocks are stored as a date and minutes
 * since midnight, with no zone, so that a 9 o'clock block stays at 9 o'clock.
 */
export function zonedTime(date: string, minutes: number, timeZone: string): number {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  const wall = Date.UTC(year, month - 1, day, 0, minutes);
  // The offset can differ on each side of a clock change, so it is looked up twice.
  const guess = wall - zoneOffset(wall, timeZone);
  return wall - zoneOffset(guess, timeZone);
}

export function clockLabel(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${String(rest).padStart(2, '0')}`;
}

export function blockReminder(
  block: PlannedBlock,
  subjectName: string | undefined,
  timeZone: string,
): Reminder | null {
  if (!block.remind) return null;
  const name = block.title || subjectName || 'Ton créneau';
  return {
    at: zonedTime(block.date, block.start - LEAD_MINUTES, timeZone),
    title: 'Bientôt l’heure',
    body: `${name} commence à ${clockLabel(block.start)}.`,
    url: `/day/${block.date}`,
  };
}

export function sessionReminder(session: RunningSession): Reminder | null {
  if (session.done || session.endedAt !== null || session.targetEnd === null) return null;
  return {
    at: session.targetEnd,
    title: 'C’est fini, bravo !',
    body: session.title
      ? `Le temps prévu pour « ${session.title} » est écoulé.`
      : 'Le temps prévu est écoulé.',
    url: '/focus',
  };
}

/** The reminders to send now: those that came due since the last send and are not too late. */
export function dueReminders(reminders: Reminder[], lastSent: number, now: number): Reminder[] {
  const from = Math.max(lastSent, now - STALE_MS);
  return reminders.filter((reminder) => reminder.at > from && reminder.at <= now);
}

/** When to wake up next, or null when nothing is planned. */
export function nextReminderAt(
  reminders: Reminder[],
  lastSent: number,
  now: number,
): number | null {
  const from = Math.max(lastSent, now - STALE_MS);
  const upcoming = reminders.filter((reminder) => reminder.at > from).map((entry) => entry.at);
  return upcoming.length > 0 ? Math.min(...upcoming) : null;
}
