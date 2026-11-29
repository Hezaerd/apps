import { rowKey } from './notificationChange.ts';
import type { Notifier } from './notificationChange.ts';
import { isQuietHour } from './nudges.ts';
import { choreSchema } from './records.ts';
import type { Chore, MemberId } from './records.ts';
import type { Push, ReminderHousehold } from './reminders.ts';

export const assignmentPushes: Notifier = (change) => {
  const { home, rows, before, memberId, now, timeZone } = change;
  const chores = rows.filter((row) => row.c === 'chores');
  if (chores.length === 0 || isQuietHour(now, timeZone)) return [];

  const previous = new Map<string, Chore | undefined>();
  return chores.flatMap((row) => {
    const prior = previous.has(row.k)
      ? previous.get(row.k)
      : choreSchema.safeParse(before.get(rowKey(row))).data;
    const after = row.v === null ? undefined : choreSchema.parse(row.v);
    previous.set(row.k, after);
    return assignmentsFor(home, prior, after, memberId);
  });
};

function assignmentsFor(
  home: ReminderHousehold,
  before: Chore | undefined,
  after: Chore | undefined,
  by: MemberId,
): { to: MemberId; push: Push }[] {
  if (!after || after.archived) return [];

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
