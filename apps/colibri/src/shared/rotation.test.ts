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
  scheduleStart,
  turnOf,
  weekdayOf,
  weekOf,
} from './rotation.ts';

const laura = memberIdSchema.parse('laura');
const jules = memberIdSchema.parse('jules');
const leo = memberIdSchema.parse('leo');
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
  const chore: Chore = {
    ...daily,
    schedule: { kind: 'days', days: [1, 4], every: 1 },
    rotation: [jules, leo],
  };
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
    schedule: { kind: 'days', days: [1, 4], every: 1 },
    rotation: [leo, laura],
  };
  assert.equal(occurrenceIndex(chore, date('2026-11-05')), 0);
  assert.equal(turnOf(chore, date('2026-11-05')), leo);
  assert.equal(turnOf(chore, date('2026-11-09')), laura);
  assert.equal(occurrenceIndex(chore, date('2026-11-12')), 2);
});

test('fixed days every two weeks rotate only across scheduled days and slots', () => {
  const chore: Chore = {
    ...daily,
    start: date('2026-12-30'),
    schedule: { kind: 'days', days: [2, 4], every: 2 },
    times: ['08:00', '19:30'],
  };
  for (const day of ['2026-12-29', '2027-01-05', '2027-01-07', '2027-01-13']) {
    assert.equal(occursOn(chore, date(day)), false);
    assert.equal(occurrenceIndex(chore, date(day)), -1);
  }
  assert.deepEqual(
    ['2026-12-31', '2027-01-12', '2027-01-14'].flatMap((day) => [
      turnOf(chore, date(day)),
      turnOf(chore, date(day), 1),
    ]),
    [laura, jules, leo, laura, jules, leo],
  );
});

const firstDays = (chore: Chore, from: string, count: number): string[] =>
  Array.from({ length: 70 }, (_, offset) => addDays(date(from), offset))
    .filter((day) => occursOn(chore, day))
    .slice(0, count);

test('a chore every two weeks created on a Saturday starts on the next chosen Tuesday', () => {
  const saturday = date('2026-11-28');
  const schedule: Chore['schedule'] = { kind: 'days', days: [2], every: 2 };
  const chore: Chore = { ...daily, schedule, start: scheduleStart(undefined, schedule, saturday) };
  assert.deepEqual(firstDays(chore, '2026-11-28', 3), ['2026-12-01', '2026-12-15', '2026-12-29']);
});

test('a chore every two weeks created on its own day starts that day', () => {
  const tuesday = date('2026-12-01');
  const schedule: Chore['schedule'] = { kind: 'days', days: [2, 5], every: 2 };
  const chore: Chore = { ...daily, schedule, start: scheduleStart(undefined, schedule, tuesday) };
  assert.deepEqual(firstDays(chore, '2026-12-01', 3), ['2026-12-01', '2026-12-04', '2026-12-15']);
});

test('switching a weekly chore to every two weeks starts the cycle on its next chosen day', () => {
  const saturday = date('2026-11-28');
  const schedule: Chore['schedule'] = { kind: 'days', days: [1], every: 2 };
  const chore: Chore = { ...daily, schedule, start: scheduleStart(daily, schedule, saturday) };
  assert.deepEqual(firstDays(chore, '2026-11-28', 2), ['2026-11-30', '2026-12-14']);
});

test('saving a chore without changing its schedule keeps its start and its turns', () => {
  const later = date('2027-03-10');
  assert.equal(scheduleStart(daily, { ...daily.schedule }, later), daily.start);
  const fortnightly: Chore = {
    ...daily,
    start: date('2026-12-01'),
    schedule: { kind: 'days', days: [2], every: 2 },
  };
  assert.equal(
    scheduleStart(fortnightly, { kind: 'days', days: [2], every: 2 }, later),
    fortnightly.start,
  );
});

test('weekly and free schedules keep the start they had', () => {
  const later = date('2027-03-10');
  assert.equal(scheduleStart(daily, { kind: 'days', days: [1], every: 1 }, later), daily.start);
  assert.equal(scheduleStart(daily, { kind: 'free', every: 2 }, later), daily.start);
  assert.equal(scheduleStart(undefined, { kind: 'free', every: 2 }, later), later);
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
    { ...daily, id: 'other-day', schedule: { kind: 'days', days: [4], every: 1 } },
  ];
  assert.deepEqual(
    choresOn(chores, date('2026-11-02')).map((chore) => chore.id),
    ['a', 'z', 'untimed'],
  );
  assert.equal(chores[0]?.id, 'untimed');
});

test('schemas reject invalid schedules, dates, and unknown colours', () => {
  assert.equal(choreSchema.safeParse({ ...daily, rotation: [''] }).success, false);
  for (const days of [[], [1, 1]]) {
    const schedule = { kind: 'days', days, every: 1 };
    assert.equal(choreSchema.safeParse({ ...daily, schedule }).success, false);
  }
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

test('legacy days and time parse as a weekly schedule without legacy fields', () => {
  const { schedule: _, times: __, ...row } = daily;
  assert.deepEqual(choreSchema.parse({ ...row, days: [2], time: '19:30' }), {
    ...row,
    schedule: { kind: 'days', days: [2], every: 1 },
    times: ['19:30'],
  });
});

test('both schedule kinds require a whole interval of one to twelve weeks', () => {
  for (const schedule of [{ kind: 'days', days: [2] }, { kind: 'free' }]) {
    for (const every of [0, 1.5, 13])
      assert.equal(
        choreSchema.safeParse({ ...daily, schedule: { ...schedule, every } }).success,
        false,
      );
    for (const every of [1, 12])
      assert.equal(
        choreSchema.safeParse({ ...daily, schedule: { ...schedule, every } }).success,
        true,
      );
  }
});

test('a free schedule normalizes turns and requires one slot', () => {
  const schedule = { kind: 'free', every: 2 };
  assert.equal(choreSchema.parse({ ...daily, schedule, turns: 'week' }).turns, 'each');
  assert.equal(
    choreSchema.safeParse({ ...daily, schedule, times: ['08:00', null] }).success,
    false,
  );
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
