import assert from 'node:assert/strict';
import { test } from 'node:test';

import { byKey, occurrenceAt, occurrencesOn, dateOfKey, choreIdOfKey, slotOfKey } from './plan.ts';
import { choreSchema, memberSchema, parseIsoDate, parseOccurrenceKey } from './records.ts';
import { weekPlan } from './roster.ts';
import { occurrenceKey, turnOf } from './rotation.ts';
import { planReminders } from './reminders.ts';

const members = ['Laura', 'Jules', 'Moi'].map((name, i) =>
  memberSchema.parse({ id: String(i), name, color: 'rose' }),
);
const day = parseIsoDate('2026-11-17');
const base = {
  id: 'chat',
  title: 'Chat',
  emoji: '🐈',
  days: [0, 1, 2, 3, 4, 5, 6],
  start: day,
  rotation: members.map((m) => m.id),
  remind: true,
  archived: false,
};
const chore = choreSchema.parse({ ...base, times: ['08:00', '18:30'] });
const home = { members, chores: [chore], overrides: new Map(), completions: new Map() };

test('legacy chores normalize to slots and never keep time', () => {
  for (const [fields, times] of [
    [{ time: '08:00' }, ['08:00']],
    [{}, [null]],
    [{ time: 'bad', times: ['18:30', null, '08:00', null] }, ['08:00', '18:30', null, null]],
  ] as const) {
    const parsed = choreSchema.parse({ ...base, ...fields });
    assert.deepEqual(parsed.times, times);
    assert.equal('time' in parsed, false);
  }
  for (const times of [[], [null, null, null, null, null], ['08:00', '08:00'], ['24:00']])
    assert.equal(choreSchema.safeParse({ ...base, times }).success, false);
});

test('slot keys round trip and reject noncanonical or invalid keys', () => {
  for (let slot = 0; slot < 4; slot++) {
    const key = occurrenceKey('chat', day, slot);
    assert.equal(parseOccurrenceKey(key), key);
    assert.equal(choreIdOfKey(key), 'chat');
    assert.equal(dateOfKey(key), day);
    assert.equal(slotOfKey(key), slot);
  }
  for (const suffix of [':0', ':01', ':4', ':-1', ':1:junk', 'junk'])
    assert.throws(() => parseOccurrenceKey(`chat:${day}${suffix}`));
});

test('a legacy completion resolves only to slot zero', () => {
  const key = parseOccurrenceKey('chat:2026-11-17');
  const completion = { key, by: members[0]!.id, at: 1 };
  const household = { ...home, completions: byKey([completion]) };
  assert.equal(occurrenceAt(household, key)?.slot, 0);
  assert.equal(occurrenceAt(household, key)?.completion, completion);
  assert.equal(occurrenceAt(household, occurrenceKey('chat', day, 1))?.completion, undefined);
  assert.equal(occurrenceAt(household, occurrenceKey('chat', day, 2)), undefined);
});

test('each turn advances across slots and prior occurrence days', () => {
  assert.deepEqual(
    [day, parseIsoDate('2026-11-18')].flatMap((date) =>
      occurrencesOn(home, date).map((o) => o.assignee),
    ),
    [members[0]!.id, members[1]!.id, members[2]!.id, members[0]!.id],
  );
  const two = choreSchema.parse({ ...chore, rotation: members.slice(0, 2).map((m) => m.id) });
  for (const date of [day, parseIsoDate('2026-11-18'), parseIsoDate('2026-11-19')]) {
    assert.equal(turnOf(two, date, 0), members[0]!.id);
    assert.equal(turnOf(two, date, 1), members[1]!.id);
  }
});

test('a week owner holds every slot and the roster counts fourteen ticks', () => {
  const household = {
    ...home,
    chores: [choreSchema.parse({ ...chore, start: '2026-11-16', turns: 'week' })],
  };
  const plan = weekPlan(household, day, members[0]!.id);
  assert.equal(plan.roster[0]!.days.flat().length, 14);
  assert.ok(plan.roster[0]!.days.flat().every((o) => o.assignee === members[0]!.id));
});

test('reminders follow each timed slot, even on one day, and skip its tick', () => {
  const close = choreSchema.parse({ ...chore, times: ['08:00', '08:05', null] });
  const household = { ...home, chores: [close] };
  const now = Date.parse('2026-11-17T08:05:00Z');
  const due = planReminders(household, 'UTC', now, now - 6 * 60000).due;
  assert.deepEqual(
    due.map((r) => r.key),
    [occurrenceKey('chat', day, 0), occurrenceKey('chat', day, 1)],
  );
  assert.deepEqual(
    due.map((r) => r.body),
    ["C'est ton tour · 08:00", "C'est ton tour · 08:05"],
  );
  const ticked = {
    ...household,
    completions: byKey([{ key: due[0]!.key, by: members[0]!.id, at: now }]),
  };
  assert.deepEqual(
    planReminders(ticked, 'UTC', now, now - 6 * 60000).due.map((r) => r.key),
    [due[1]!.key],
  );
  assert.equal(
    planReminders(home, 'UTC', Date.parse('2026-11-17T09:00:00Z'), now).next,
    Date.parse('2026-11-17T18:30:00Z'),
  );
});

test('mixed slots sort by occurrence time and retain two distinguishable untimed slots', () => {
  const household = {
    ...home,
    chores: [
      choreSchema.parse({ ...chore, times: ['18:30', null, '08:00', null] }),
      choreSchema.parse({ ...chore, id: 'table', times: ['12:00'] }),
    ],
  };
  const all = occurrencesOn(household, day);
  assert.deepEqual(
    all.map((o) => o.time),
    ['08:00', '12:00', '18:30', null, null],
  );
  assert.deepEqual(
    all.filter((o) => o.time === null).map((o) => o.slot),
    [2, 3],
  );
});
