import assert from 'node:assert/strict';
import { test } from 'node:test';

import { byKey } from './plan.ts';
import { choreSchema, memberIdSchema, memberSchema, parseIsoDate } from './records.ts';
import type { Chore, Completion, Override } from './records.ts';
import { STALE_MS, dayIn, minuteIn, planReminders, zonedTime } from './reminders.ts';
import type { ReminderHousehold } from './reminders.ts';
import { occurrenceKey } from './rotation.ts';

const PARIS = 'Europe/Paris';
const laura = memberIdSchema.parse('laura');
const jules = memberIdSchema.parse('jules');
const leo = memberIdSchema.parse('leo');
const members = [
  memberSchema.parse({ id: laura, name: 'Laura', color: 'rose' }),
  memberSchema.parse({ id: jules, name: 'Jules', color: 'ciel' }),
  memberSchema.parse({ id: leo, name: 'Léo', color: 'menthe' }),
];

const table = choreSchema.parse({
  id: 'table',
  title: 'Mettre la table',
  emoji: '🍴',
  days: [0, 1, 2, 3, 4, 5, 6],
  start: '2026-01-05',
  rotation: [laura, jules, leo],
  times: ['19:30'],
  remind: true,
  archived: false,
});

function household(
  chores: Chore[],
  overrides: Override[] = [],
  completions: Completion[] = [],
): ReminderHousehold {
  return { members, chores, overrides: byKey(overrides), completions: byKey(completions) };
}

const day = parseIsoDate('2026-11-16');
const key = occurrenceKey('table', day);
const at = Date.parse('2026-11-16T18:30:00Z');

test('a reminder goes to the member whose turn it is, at the chore time in Paris', () => {
  const { due, next } = planReminders(household([table]), PARIS, at, at - 60_000);
  assert.deepEqual(due, [
    {
      at,
      key,
      to: laura,
      title: '🍴 Mettre la table',
      body: "C'est ton tour · 19:30",
      url: '/?open=table%3A2026-11-16',
    },
  ]);
  assert.equal(next, at);
  const after = planReminders(household([table]), PARIS, at, at);
  assert.deepEqual(after.due, [], 'a sent reminder is not sent again');
  assert.equal(after.next, Date.parse('2026-11-17T18:30:00Z'), 'the next one is tomorrow');
});

test('a swap moves the reminder to the swapped-in member', () => {
  const { due } = planReminders(
    household([table], [{ key, assignee: jules, by: leo }]),
    PARIS,
    at,
    at - 60_000,
  );
  assert.deepEqual(
    due.map((reminder) => reminder.to),
    [jules],
  );
});

test('an open chore only reminds the member who took the occurrence', () => {
  const open = { ...table, rotation: [] };
  assert.deepEqual(planReminders(household([open]), PARIS, at, at - 60_000), {
    due: [],
    next: null,
  });
  const taken = household([open], [{ key, assignee: jules, by: jules }]);
  const { due } = planReminders(taken, PARIS, at, at - 60_000);
  assert.deepEqual(
    due.map((reminder) => reminder.to),
    [jules],
  );
  assert.deepEqual(planReminders(taken, PARIS, at, at), { due: [], next: null });
});

test('a ticked occurrence is not reminded and the plan moves to the next one', () => {
  const { due, next } = planReminders(
    household([table], [], [{ key, by: laura, at: at - 3_600_000 }]),
    PARIS,
    at,
    at - 60_000,
  );
  assert.deepEqual(due, []);
  assert.equal(next, Date.parse('2026-11-17T18:30:00Z'));
});

test('19:30 stays 19:30 in Paris across both clock changes of 2026', () => {
  for (const [before, after] of [
    ['2026-03-28T18:30:00Z', '2026-03-29T17:30:00Z'],
    ['2026-10-24T17:30:00Z', '2026-10-25T18:30:00Z'],
  ] as const) {
    const sent = Date.parse(before);
    const { next } = planReminders(household([table]), PARIS, sent, sent);
    assert.equal(next, Date.parse(after), `the reminder after ${before} is at ${after}`);
    for (const instant of [sent, next ?? 0]) assert.equal(minuteIn(instant, PARIS), 19 * 60 + 30);
    assert.equal(dayIn(next ?? 0, PARIS), after.slice(0, 10));
  }
});

test('a chore without a time or with reminders off plans nothing', () => {
  const untimed = { ...table, times: [null] };
  const quiet = { ...table, id: 'quiet', remind: false };
  const plan = planReminders(household([untimed, quiet]), PARIS, at, at - 60_000);
  assert.deepEqual(plan, { due: [], next: null });
});

test('a reminder more than 15 minutes late is dropped, one just under is still sent', () => {
  const late = planReminders(household([table]), PARIS, at + STALE_MS + 60_000, at - 60_000);
  assert.deepEqual(late.due, []);
  assert.equal(late.next, Date.parse('2026-11-17T18:30:00Z'));
  const close = planReminders(household([table]), PARIS, at + STALE_MS - 60_000, at - 60_000);
  assert.deepEqual(
    close.due.map((reminder) => reminder.key),
    [key],
  );
});

test('a chore that starts later still gets its first reminder', () => {
  const later = { ...table, start: parseIsoDate('2027-02-01') };
  const { next } = planReminders(household([later]), PARIS, at, at);
  assert.equal(next, Date.parse('2027-02-01T18:30:00Z'));
});

test('fixed reminders skip inactive weeks even when the cycle exceeds eight weeks', () => {
  const fixed: Chore = {
    ...table,
    start: parseIsoDate('2026-11-16'),
    schedule: { kind: 'days', days: [1], every: 12 },
  };
  const home = household([fixed]);
  const next = Date.parse('2027-02-08T18:30:00Z');
  assert.equal(planReminders(home, PARIS, at, at - 60_000).due[0]?.key, key);
  const inactive = Date.parse('2026-11-23T18:30:00Z');
  assert.deepEqual(planReminders(home, PARIS, inactive, at), { due: [], next });
  assert.equal(planReminders(home, PARIS, next, at).due[0]?.key, 'table:2027-02-08');
});

test('free reminders use the pending key once and wait for a tick before rescheduling', () => {
  const free: Chore = { ...table, start: day, schedule: { kind: 'free', every: 2 } };
  const home = household([free], [{ key, assignee: leo, by: jules }]);
  const plan = planReminders(home, PARIS, at, at - 60_000);
  assert.deepEqual(
    plan.due.map((reminder) => ({ key: reminder.key, to: reminder.to })),
    [{ key, to: leo }],
  );
  assert.deepEqual(planReminders(home, PARIS, at, at), { due: [], next: null });
  const on = parseIsoDate('2026-11-17');
  const tickedAt = zonedTime(on, '18:00', PARIS);
  assert.deepEqual(planReminders(home, PARIS, tickedAt, at), { due: [], next: null });
  const ticked = household([free], [], [{ key, by: leo, at: tickedAt, on }]);
  const next = Date.parse('2026-12-01T18:30:00Z');
  assert.deepEqual(planReminders(ticked, PARIS, tickedAt, at), { due: [], next });
  assert.equal(planReminders(ticked, PARIS, next, at).due[0]?.to, jules);
});

test('a missed free reminder cannot spill into the following day within the grace period', () => {
  const free: Chore = {
    ...table,
    start: day,
    schedule: { kind: 'free', every: 2 },
    times: ['23:55'],
  };
  const now = Date.parse('2026-11-16T23:00:00Z');
  assert.deepEqual(planReminders(household([free]), PARIS, now, at), { due: [], next: null });
});
