import { isQuietHour } from './nudges.ts';
import type { Chore, MemberId } from './records.ts';
import type { Push, ReminderHousehold } from './reminders.ts';

export function assignmentPushes(
  home: ReminderHousehold,
  before: Chore | undefined,
  after: Chore | undefined,
  by: MemberId,
  now: number,
  timeZone: string,
): { to: MemberId; push: Push }[] {
  if (!after || after.archived || isQuietHour(now, timeZone)) return [];

  const previous = new Set(before?.archived ? [] : before?.rotation);
  const names = new Map(home.members.map(({ id, name }) => [id, name]));
  const sender = names.get(by) ?? "Quelqu'un";
  const push = {
    title: `${after.emoji} ${after.title}`,
    body: `${sender} te confie cette corvée`,
    url: '/corvees',
  };
  return [...new Set(after.rotation)]
    .filter((to) => to !== by && !previous.has(to) && names.has(to))
    .map((to) => ({ to, push }));
}
