import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byKey, occurrenceOf } from './plan.ts';
import {
  choreSchema,
  COLLECTIONS,
  memberIdSchema,
  memberSchema,
  parseIsoDate,
  parseOccurrenceKey,
} from './records.ts';
import type { Chore } from './records.ts';
import {
  addDays,
  choresOn,
  occurrenceIndex,
  occurrenceKey,
  occursOn,
  turnOf,
  weekdayOf,
  weekOf,
} from './rotation.ts';

const laura = memberIdSchema.parse('laura');
const jules = memberIdSchema.parse('jules');
const leo = memberIdSchema.parse('moi');
const date = parseIsoDate;
const daily = choreSchema.parse({
  id: 'table',
  title: 'Mettre la table',
  emoji: '🍴',
  days: [0, 1, 2, 3, 4, 5, 6],
  start: '2026-11-02',
  rotation: [laura, jules, leo],
  times: ['19:30'],
  remind: true,
  archived: false,
});
const home = { chores: [daily], overrides: new Map(), completions: new Map() };

test('daily turns rotate over three members and wrap around', () => {
  assert.deepEqual(
    ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'].map((day) => turnOf(daily, date(day))),
    [laura, jules, leo, laura],
  );
  assert.equal(occurrenceIndex(daily, date('2026-11-18')), 16);
});

test('one member gets every turn across slots and weeks', () => {
  for (const turns of ['each', 'week'] as const) {
    const chore = choreSchema.parse({
      ...daily,
      rotation: [leo],
      turns,
      times: ['08:00', '19:30'],
    });
    for (const offset of [0, 1, 7, 16]) {
      for (const slot of [0, 1]) {
        assert.equal(turnOf(chore, addDays(chore.start, offset), slot), leo);
      }
    }
  }
});

test('Monday and Thursday chores skip days and rotate by occurrence', () => {
  const chore: Chore = { ...daily, days: [1, 4], rotation: [jules, leo] };
  assert.equal(occursOn(chore, date('2026-11-03')), false);
  assert.equal(occurrenceOf(home, chore, date('2026-11-03')), undefined);
  assert.deepEqual(
    ['2026-11-02', '2026-11-05', '2026-11-09', '2026-11-12'].map((day) => turnOf(chore, date(day))),
    [jules, leo, jules, leo],
  );
  assert.equal(occurrenceIndex(chore, date('2026-11-12')), 3);
});

test('a start between scheduled weekdays begins at the next occurrence', () => {
  const chore: Chore = {
    ...daily,
    start: date('2026-11-03'),
    days: [1, 4],
    rotation: [leo, laura],
  };
  assert.equal(occurrenceIndex(chore, date('2026-11-05')), 0);
  assert.equal(turnOf(chore, date('2026-11-05')), leo);
  assert.equal(turnOf(chore, date('2026-11-09')), laura);
  assert.equal(occurrenceIndex(chore, date('2026-11-12')), 2);
});

test('an override wins only for its own occurrence', () => {
  const key = occurrenceKey(daily.id, date('2026-11-02'));
  const swapped = { ...home, overrides: byKey([{ key, assignee: leo, by: laura }]) };
  assert.equal(key, 'table:2026-11-02');
  assert.equal(occurrenceOf(swapped, daily, date('2026-11-02'))?.assignee, leo);
  assert.equal(occurrenceOf(swapped, daily, date('2026-11-03'))?.assignee, jules);
  assert.equal(
    occurrenceOf(swapped, { ...daily, id: 'chat' }, date('2026-11-02'))?.assignee,
    laura,
  );
});

test('dates before start have no occurrence, even with an override', () => {
  const day = date('2026-11-01');
  const key = occurrenceKey(daily.id, day);
  const swapped = { ...home, overrides: byKey([{ key, assignee: leo, by: laura }]) };
  assert.equal(occursOn(daily, day), false);
  assert.equal(occurrenceIndex(daily, day), -1);
  assert.equal(occurrenceOf(swapped, daily, day), undefined);
  assert.deepEqual(choresOn([daily], day), []);
});

test('weeks run Monday to Sunday across month and year boundaries', () => {
  assert.deepEqual(weekOf(date('2026-04-01')), [
    '2026-03-30',
    '2026-03-31',
    '2026-04-01',
    '2026-04-02',
    '2026-04-03',
    '2026-04-04',
    '2026-04-05',
  ]);
  assert.deepEqual(weekOf(date('2027-01-03')), [
    '2026-12-28',
    '2026-12-29',
    '2026-12-30',
    '2026-12-31',
    '2027-01-01',
    '2027-01-02',
    '2027-01-03',
  ]);
});

test('weekdays and day arithmetic use UTC independently of process TZ', () => {
  assert.equal(weekdayOf(date('2026-11-01')), 0);
  assert.equal(weekdayOf(date('2026-11-02')), 1);
  assert.equal(weekdayOf(date('2026-11-18')), 3);
  assert.equal(weekdayOf(date('2026-11-21')), 6);
  assert.equal(addDays(date('2024-02-28'), 1), '2024-02-29');
  assert.equal(addDays(date('2026-03-08'), 1), '2026-03-09');
  assert.equal(addDays(date('2026-11-01'), -1), '2026-10-31');
  assert.throws(() => addDays(date('2026-11-01'), 0.5));
});

test('daily lists omit archived chores and sort by time, then French title', () => {
  const chores: Chore[] = [
    { ...daily, id: 'untimed', times: [null] },
    { ...daily, id: 'z', title: 'Vider', times: ['08:00'] },
    { ...daily, id: 'a', title: 'Aspirer', times: ['08:00'] },
    { ...daily, id: 'archived', archived: true },
    { ...daily, id: 'other-day', days: [4] },
  ];
  assert.deepEqual(
    choresOn(chores, date('2026-11-02')).map((chore) => chore.id),
    ['a', 'z', 'untimed'],
  );
  assert.equal(chores[0]?.id, 'untimed');
});

test('schemas reject invalid schedules, dates, and unknown colours', () => {
  assert.equal(choreSchema.safeParse({ ...daily, rotation: [''] }).success, false);
  assert.equal(choreSchema.safeParse({ ...daily, days: [] }).success, false);
  assert.equal(choreSchema.safeParse({ ...daily, days: [1, 1] }).success, false);
  for (const invalid of ['2026-02-29', '2026-04-31', '2026-13-01', '2026-1-01', 'garbage']) {
    assert.equal(choreSchema.safeParse({ ...daily, start: invalid }).success, false);
    assert.throws(() => parseIsoDate(invalid));
    assert.throws(() => parseOccurrenceKey(`table:${invalid}`));
  }
  assert.equal(
    memberSchema.safeParse({ id: laura, name: 'Laura', color: 'unknown' }).success,
    false,
  );
  for (const color of ['rose', 'ciel', 'menthe']) {
    assert.equal(memberSchema.safeParse({ id: laura, name: 'Laura', color }).success, true);
  }
  assert.equal(choreSchema.safeParse({ ...daily, times: ['24:00'] }).success, false);
  assert.throws(() => parseOccurrenceKey(':2026-11-02'));
  assert.throws(() => parseOccurrenceKey('a:b:2026-11-02'));
  assert.equal(parseOccurrenceKey('table:2024-02-29'), 'table:2024-02-29');
});

test('collection schemas validate override and completion rows', () => {
  const key = occurrenceKey('table', date('2026-11-02'));
  assert.deepEqual(COLLECTIONS.overrides.schema.parse({ key, assignee: leo, by: laura }), {
    key,
    assignee: leo,
    by: laura,
  });
  assert.deepEqual(COLLECTIONS.completions.schema.parse({ key, by: leo, at: 123 }), {
    key,
    by: leo,
    at: 123,
  });
  assert.equal(
    COLLECTIONS.overrides.schema.safeParse({ key: 'bad', assignee: leo, by: laura }).success,
    false,
  );
  assert.equal(
    COLLECTIONS.completions.schema.safeParse({ key: 'table:2026-02-29', by: leo, at: 123 }).success,
    false,
  );
  assert.equal(
    COLLECTIONS.completions.schema.safeParse({ key, by: leo, at: Infinity }).success,
    false,
  );
  assert.equal(COLLECTIONS.chores.schema.parse(daily).id, 'table');
});
