import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  byKey,
  choreIdOfKey,
  dateOfKey,
  freeDueDate,
  localDate,
  occurrenceAt,
  occurrenceOf,
  occurrenceState,
  occurrencesOn,
} from './plan.ts';
import type { Household } from './plan.ts';
import { choreSchema, memberIdSchema, parseIsoDate } from './records.ts';
import type { Chore, Completion, Override } from './records.ts';
import { turnNote } from './roster.ts';
import { occurrenceKey } from './rotation.ts';

const laura = memberIdSchema.parse('laura');
const jules = memberIdSchema.parse('jules');
const leo = memberIdSchema.parse('leo');
const date = parseIsoDate;

const table = choreSchema.parse({
  id: 'table',
  title: 'Mettre la table',
  emoji: '🍴',
  days: [0, 1, 2, 3, 4, 5, 6],
  start: '2026-11-02',
  rotation: [laura, jules, leo],
  times: ['19:30'],
  remind: false,
  archived: false,
});
const poubelles: Chore = {
  ...table,
  id: 'poubelles',
  title: 'Sortir les poubelles',
  schedule: { kind: 'days', days: [1, 4], every: 1 },
  rotation: [jules, leo],
  times: ['20:00'],
};
const lawn: Chore = {
  ...table,
  id: 'lawn',
  title: 'Tondre la pelouse',
  schedule: { kind: 'free', every: 2 },
  start: date('2026-11-16'),
  times: [null],
};

function household(
  chores: Chore[],
  overrides: Override[] = [],
  completions: Completion[] = [],
): Household {
  return { chores, overrides: byKey(overrides), completions: byKey(completions) };
}

test('a day lists each chore with its turn, its swap and its tick', () => {
  const day = date('2026-11-16');
  const swapped = occurrenceKey('table', day);
  const done = occurrenceKey('poubelles', day);
  const plan = occurrencesOn(
    household(
      [poubelles, table],
      [{ key: swapped, assignee: jules, by: leo }],
      [{ key: done, by: laura, at: 1 }],
    ),
    day,
    day,
  );
  assert.deepEqual(
    plan.map(({ key, turn, assignee, completion }) => ({
      key,
      turn,
      assignee,
      by: completion?.by,
    })),
    [
      { key: swapped, turn: leo, assignee: jules, by: undefined },
      { key: done, turn: jules, assignee: jules, by: laura },
    ],
  );
});

test('an open chore has a scheduled occurrence anyone can take', () => {
  const chore = choreSchema.parse({ ...poubelles, rotation: [] });
  const day = date('2026-11-16');
  const home = household([chore]);
  const [open] = occurrencesOn(home, day, day);
  assert.ok(open);
  assert.equal(open.turn, null);
  assert.equal(open.assignee, null);
  assert.equal(occurrenceOf(home, chore, day, 1), undefined);
  assert.deepEqual(occurrencesOn(home, date('2026-11-17'), day), []);

  const claimed = household([chore], [{ key: open.key, assignee: leo, by: leo }]);
  const taken = occurrenceAt(claimed, open.key);
  assert.ok(taken);
  assert.equal(taken.turn, null);
  assert.equal(taken.assignee, leo);
  assert.equal(turnNote(taken, leo), undefined);
  assert.equal(occurrenceOf(claimed, chore, date('2026-11-19'))?.assignee, null);
});

test('archived chores leave the day but stay reachable by key', () => {
  const day = date('2026-11-16');
  const archived = household([{ ...table, archived: true }]);
  assert.deepEqual(occurrencesOn(archived, day, day), []);
  assert.equal(occurrenceAt(archived, occurrenceKey('table', day))?.turn, leo);
  assert.equal(occurrenceAt(archived, occurrenceKey('table', date('2026-11-01'))), undefined);
  assert.equal(occurrenceAt(archived, occurrenceKey('ghost', day)), undefined);
});

test('an unticked occurrence is late only once its day has passed', () => {
  const sunday = date('2026-11-15');
  const done = occurrenceKey('table', sunday);
  const home = household([table], [], [{ key: done, by: laura, at: 1 }]);
  const states = (day: string, today: string) =>
    occurrencesOn(home, date(day), date(today)).map((occurrence) =>
      occurrenceState(occurrence, date(today)),
    );
  assert.deepEqual(states('2026-11-15', '2026-11-16'), ['done']);
  assert.deepEqual(states('2026-11-14', '2026-11-16'), ['late']);
  assert.deepEqual(states('2026-11-16', '2026-11-16'), ['open']);
  assert.deepEqual(states('2026-11-17', '2026-11-16'), ['open']);
});

test('free due dates use the completion day or the key for older ticks', () => {
  const key = occurrenceKey(lawn.id, lawn.start);
  const unrelated = { key: occurrenceKey('lawn-other', lawn.start), by: leo, at: 2 };
  assert.equal(freeDueDate(lawn, [unrelated]), lawn.start);
  assert.equal(freeDueDate(lawn, [{ key, by: leo, at: 1 }, unrelated]), '2026-11-30');
  for (const [on, next] of [
    ['2026-11-14', '2026-11-28'],
    ['2026-11-22', '2026-12-06'],
    ['2026-11-02', '2026-11-17'],
    ['2026-10-31', '2026-11-17'],
  ]) {
    assert.equal(freeDueDate(lawn, [{ key, by: leo, at: 1, on: date(on!) }]), next);
  }
});

test('a pending free chore appears only when due, then rolls forward with its key and swap', () => {
  const key = occurrenceKey(lawn.id, lawn.start);
  const home = household([lawn], [{ key, assignee: jules, by: leo }]);
  const before = date('2026-11-14');
  const after = date('2026-11-18');
  assert.deepEqual(occurrencesOn(home, before, before), []);
  const [upcoming] = occurrencesOn(home, lawn.start, before);
  assert.ok(upcoming);
  assert.equal(upcoming.key, key);
  assert.equal(occurrenceState(upcoming, before), 'open');
  assert.deepEqual(occurrencesOn(home, lawn.start, after), []);
  assert.deepEqual(occurrencesOn(home, date('2026-11-19'), after), []);
  const [late] = occurrencesOn(home, after, after);
  assert.ok(late);
  assert.deepEqual(late, upcoming);
  assert.deepEqual(occurrenceAt(home, key), late);
  assert.equal(late.date, lawn.start);
  assert.equal(late.assignee, jules);
  assert.equal(occurrenceState(late, after), 'late');
  assert.equal(occurrenceAt(home, occurrenceKey(lawn.id, after)), undefined);
});

test('free chores move a tick to its actual day and retain older history after interval edits', () => {
  const edited: Chore = { ...lawn, schedule: { kind: 'free', every: 3 } };
  const first = { key: occurrenceKey(lawn.id, lawn.start), by: leo, at: 1 };
  const second = {
    key: occurrenceKey(lawn.id, date('2026-11-30')),
    by: laura,
    at: 2,
    on: date('2026-11-28'),
  };
  const other = { key: occurrenceKey('lawn-other', date('2026-11-19')), by: leo, at: 3 };
  const home = household([edited], [], [second, other, first]);
  const today = date('2026-11-29');
  const next = date('2026-12-19');
  assert.equal(freeDueDate(edited, home.completions.values()), next);
  assert.equal(occurrenceAt(home, first.key)?.turn, laura);
  assert.equal(occurrencesOn(home, lawn.start, today)[0]?.completion, first);
  assert.equal(occurrenceAt(home, second.key)?.turn, jules);
  assert.equal(occurrenceAt(home, second.key)?.completion, second);
  assert.equal(occurrencesOn(home, second.on, today)[0]?.key, second.key);
  assert.deepEqual(occurrencesOn(home, date('2026-11-30'), today), []);
  const [pending] = occurrencesOn(home, next, today);
  assert.equal(pending?.key, occurrenceKey(lawn.id, next));
  assert.equal(pending?.turn, leo);
});

test('free history retains completed slots when changed from fixed days', () => {
  const key = occurrenceKey(lawn.id, lawn.start, 1);
  const home = household([lawn], [], [{ key, by: leo, at: 1 }]);
  const [done] = occurrencesOn(home, lawn.start, lawn.start);
  assert.equal(done?.key, key);
  assert.equal(occurrenceAt(home, key)?.completion?.by, leo);
  assert.equal(occurrenceAt(home, occurrenceKey(lawn.id, date('2026-11-30')))?.turn, jules);
  assert.equal(occurrenceAt(home, occurrenceKey(lawn.id, date('2026-11-30'), 1)), undefined);
});

test('keys split back into chore and date, even for ids with dashes', () => {
  const key = occurrenceKey('lave-vaisselle', date('2026-11-16'));
  assert.equal(choreIdOfKey(key), 'lave-vaisselle');
  assert.equal(dateOfKey(key), '2026-11-16');
});

test('the local date follows the device clock, not UTC', () => {
  assert.equal(localDate(new Date(2026, 10, 16, 23, 59)), '2026-11-16');
  assert.equal(localDate(new Date(2026, 11, 31, 0, 1)), '2026-12-31');
});
