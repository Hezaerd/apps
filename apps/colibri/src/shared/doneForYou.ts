import { rowKey } from './notificationChange.ts';
import type { Notifier } from './notificationChange.ts';
import { isQuietHour } from './nudges.ts';
import { occurrenceAt } from './plan.ts';
import { completionSchema } from './records.ts';

export const doneForYouPushes: Notifier = ({ home, rows, before, now, timeZone }) => {
  const completions = rows.filter((row) => row.c === 'completions');
  if (completions.length === 0 || isQuietHour(now, timeZone)) return [];

  const final = new Map(completions.map((row) => [row.k, row]));
  return [...final.values()].flatMap((row) => {
    if (row.v === null || before.get(rowKey(row)) != null) return [];
    const { key, by } = completionSchema.parse(row.v);
    const occurrence = occurrenceAt(home, key);
    if (!occurrence || occurrence.assignee === null || occurrence.assignee === by) return [];

    const { assignee, chore } = occurrence;
    const sender = home.members.find(({ id }) => id === by)?.name ?? "Quelqu'un";
    return [
      {
        to: assignee,
        push: {
          title: `${chore.emoji} ${chore.title}`,
          body: `${sender} l'a fait à ta place`,
          url: `/?open=${encodeURIComponent(key)}`,
        },
      },
    ];
  });
};
