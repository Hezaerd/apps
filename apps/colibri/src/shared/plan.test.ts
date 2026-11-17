import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  byKey,
  choreIdOfKey,
  dateOfKey,
  localDate,
  nextOccurrence,
  occurrenceAt,
  occurrenceState,
  occurrencesOn,
  tally,
} from './plan.ts';
import type { Household } from './plan.ts';
import { choreSchema, memberIdSchema, parseIsoDate } from './records.ts';
import type { Chore, Completion, Override } from './records.ts';
import { occurrenceKey } from './rotation.ts';

const laura = memberIdSchema.parse('laura');
const jules = memberIdSchema.parse('jules');
const leo = memberIdSchema.parse('moi');
const date = parseIsoDate;

const table = choreSchema.parse({
  id: 'table',
  title: 'Mettre la table',
  emoji: '🍴',
  days: [0, 1, 2, 3, 4, 5, 6],
  start: '2026-11-02',
  rotation: [laura, jules, leo],
  time: '19:30',
  remind: false,
  archived: false,
});
const poubelles: Chore = {
  ...table,
  id: 'poubelles',
  title: 'Sortir les poubelles',
  days: [1, 4],
  rotation: [jules, leo],
  time: '20:00',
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

test('archived chores leave the day but stay reachable by key', () => {
  const day = date('2026-11-16');
  const archived = household([{ ...table, archived: true }]);
  assert.deepEqual(occurrencesOn(archived, day), []);
  assert.equal(occurrenceAt(archived, occurrenceKey('table', day))?.turn, leo);
  assert.equal(occurrenceAt(archived, occurrenceKey('table', date('2026-11-01'))), undefined);
  assert.equal(occurrenceAt(archived, occurrenceKey('ghost', day)), undefined);
});

test('the next occurrence skips to the next scheduled weekday and honours swaps', () => {
  const monday = date('2026-11-16');
  const thursday = date('2026-11-19');
  const swap = { key: occurrenceKey('poubelles', thursday), assignee: laura, by: jules };
  const next = nextOccurrence(household([poubelles], [swap]), poubelles, monday);
  assert.equal(next?.date, thursday);
  assert.equal(next?.turn, leo);
  assert.equal(next?.assignee, laura);
  assert.equal(nextOccurrence(household([table]), table, date('2026-11-21'))?.date, '2026-11-22');
});

test('the next occurrence of a chore that starts later is its first one', () => {
  const later: Chore = { ...poubelles, start: date('2026-12-01') };
  const next = nextOccurrence(household([later]), later, date('2026-11-16'));
  assert.equal(next?.date, '2026-12-03');
  assert.equal(next?.turn, jules);
});

test('the tally counts ticks by who ticked, only inside the given days', () => {
  const week = ['2026-11-16', '2026-11-17'].map(date);
  const completions: Completion[] = [
    { key: occurrenceKey('table', date('2026-11-16')), by: laura, at: 1 },
    { key: occurrenceKey('poubelles', date('2026-11-16')), by: laura, at: 2 },
    { key: occurrenceKey('table', date('2026-11-17')), by: leo, at: 3 },
    { key: occurrenceKey('table', date('2026-11-15')), by: jules, at: 4 },
  ];
  assert.deepEqual(
    tally(completions, week),
    new Map([
      [laura, 2],
      [leo, 1],
    ]),
  );
});

test('an unticked occurrence is late only once its day has passed', () => {
  const sunday = date('2026-11-15');
  const done = occurrenceKey('table', sunday);
  const home = household([table], [], [{ key: done, by: laura, at: 1 }]);
  const states = (day: string, today: string) =>
    occurrencesOn(home, date(day)).map((occurrence) => occurrenceState(occurrence, date(today)));
  assert.deepEqual(states('2026-11-15', '2026-11-16'), ['done']);
  assert.deepEqual(states('2026-11-14', '2026-11-16'), ['late']);
  assert.deepEqual(states('2026-11-16', '2026-11-16'), ['open']);
  assert.deepEqual(states('2026-11-17', '2026-11-16'), ['open']);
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
