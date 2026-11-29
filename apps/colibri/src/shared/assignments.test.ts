import assert from 'node:assert/strict';
import { test } from 'node:test';

import { assignmentPushes as notifyAssignments } from './assignments.ts';
import { rowKey } from './notificationChange.ts';
import { choreSchema, memberIdSchema, memberSchema } from './records.ts';
import type { Chore, MemberId } from './records.ts';
import type { ReminderHousehold } from './reminders.ts';

const laura = memberIdSchema.parse('laura');
const jules = memberIdSchema.parse('jules');
const leo = memberIdSchema.parse('moi');
const guest = memberIdSchema.parse('guest');
const home: ReminderHousehold = {
  members: [
    memberSchema.parse({ id: laura, name: 'Laura', color: 'rose' }),
    memberSchema.parse({ id: jules, name: 'Jules', color: 'ciel' }),
    memberSchema.parse({ id: leo, name: 'Moi', color: 'menthe' }),
  ],
  chores: [],
  overrides: new Map(),
  completions: new Map(),
};
const table = choreSchema.parse({
  id: 'table',
  title: 'Mettre la table',
  emoji: '🍴',
  days: [0, 1, 2, 3, 4, 5, 6],
  start: '2026-11-16',
  rotation: [laura, jules, leo],
  times: [null],
  remind: false,
  archived: false,
});
const timeZone = 'America/Puerto_Rico';
const now = Date.parse('2026-11-16T22:00:00Z');
const push = {
  title: '🍴 Mettre la table',
  body: 'Laura te confie cette corvée',
  url: '/corvees',
};

function assignmentPushes(
  household: ReminderHousehold,
  before: Chore | undefined,
  after: Chore | undefined,
  memberId: MemberId,
  at: number,
  zone: string,
) {
  const row = { c: 'chores', k: table.id, v: after ?? null, u: at, s: 1 };
  return notifyAssignments({
    home: household,
    before: new Map([[rowKey(row), before ?? null]]),
    rows: [row],
    memberId,
    trip: null,
    now: at,
    timeZone: zone,
  });
}

test('a new chore notifies everyone in the rotation except its author', () => {
  assert.deepEqual(assignmentPushes(home, undefined, table, laura, now, timeZone), [
    { to: jules, push },
    { to: leo, push },
  ]);
});

test('a chore assigned only to its author sends nothing', () => {
  const solo = { ...table, rotation: [laura] as typeof table.rotation };
  assert.deepEqual(assignmentPushes(home, undefined, solo, laura, now, timeZone), []);
});

test('adding a member to an existing rotation notifies only that member', () => {
  const before = { ...table, rotation: [laura, jules] as typeof table.rotation };
  assert.deepEqual(assignmentPushes(home, before, table, laura, now, timeZone), [
    { to: leo, push },
  ]);
});

test('writing the same chore again sends nothing', () => {
  assert.deepEqual(assignmentPushes(home, table, table, laura, now, timeZone), []);
});

test('editing the title without changing the rotation sends nothing', () => {
  const renamed = { ...table, title: 'Dresser la table' };
  assert.deepEqual(assignmentPushes(home, table, renamed, laura, now, timeZone), []);
});

test('archiving or deleting a chore sends nothing, and restoring it gives out the chore again', () => {
  const archived = { ...table, archived: true };
  assert.deepEqual(assignmentPushes(home, undefined, archived, laura, now, timeZone), []);
  assert.deepEqual(assignmentPushes(home, table, archived, laura, now, timeZone), []);
  assert.deepEqual(assignmentPushes(home, table, undefined, laura, now, timeZone), []);
  assert.deepEqual(assignmentPushes(home, archived, table, laura, now, timeZone), [
    { to: jules, push },
    { to: leo, push },
  ]);
});

test('only current household members receive a push, once per member', () => {
  const chore = { ...table, rotation: [jules, guest, jules] as typeof table.rotation };
  assert.deepEqual(assignmentPushes(home, undefined, chore, laura, now, timeZone), [
    { to: jules, push },
  ]);
});

test('assignment pushes respect quiet hours in the household time zone', () => {
  const quietStart = Date.parse('2026-11-17T02:00:00Z');
  const beforeMorning = Date.parse('2026-11-17T10:59:00Z');
  const morning = Date.parse('2026-11-17T11:00:00Z');
  assert.deepEqual(assignmentPushes(home, undefined, table, laura, quietStart, timeZone), []);
  assert.deepEqual(assignmentPushes(home, undefined, table, laura, beforeMorning, timeZone), []);
  assert.equal(assignmentPushes(home, undefined, table, laura, morning, timeZone).length, 2);
});
