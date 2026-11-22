import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  byKey,
  choreIdOfKey,
  dateOfKey,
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
const leo = memberIdSchema.parse('moi');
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
  days: [1, 4],
  rotation: [jules, leo],
  times: ['20:00'],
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

test('an open chore has a scheduled occurrence anyone can take', () => {
  const chore = choreSchema.parse({ ...poubelles, rotation: [] });
  const day = date('2026-11-16');
  const home = household([chore]);
  const [open] = occurrencesOn(home, day);
  assert.ok(open);
  assert.equal(open.turn, null);
  assert.equal(open.assignee, null);
  assert.equal(occurrenceOf(home, chore, day, 1), undefined);
  assert.deepEqual(occurrencesOn(home, date('2026-11-17')), []);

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
  assert.deepEqual(occurrencesOn(archived, day), []);
  assert.equal(occurrenceAt(archived, occurrenceKey('table', day))?.turn, leo);
  assert.equal(occurrenceAt(archived, occurrenceKey('table', date('2026-11-01'))), undefined);
  assert.equal(occurrenceAt(archived, occurrenceKey('ghost', day)), undefined);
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
