import assert from 'node:assert/strict';
import { test } from 'node:test';

import { byKey, localClock, occurrenceOf, occurrencesOn } from './plan.ts';
import type { Household } from './plan.ts';
import { choreSchema, memberSchema, parseIsoDate } from './records.ts';
import type { Completion, Override } from './records.ts';
import { dayOfWeekTurn, memberMarks, turnNote } from './roster.ts';
import { occurrenceKey } from './rotation.ts';

const date = parseIsoDate;
const [laura, jules, leo] = [
  { id: 'laura', name: 'Laura', color: 'rose' },
  { id: 'jules', name: 'Jules', color: 'ciel' },
  { id: 'leo', name: 'Léo', color: 'menthe' },
].map((member) => memberSchema.parse(member).id);

const chore = (fields: Record<string, unknown>) =>
  choreSchema.parse({
    emoji: '✨',
    days: [0, 1, 2, 3, 4, 5, 6],
    start: '2026-11-02',
    remind: false,
    archived: false,
    ...fields,
  });

// The week of Monday 2026-11-16 is the third since the chores start, so week turns give rotation[2 % n].
const vaisselle = chore({
  id: 'vaisselle',
  title: 'Vaisselle',
  turns: 'week',
  rotation: [laura, jules, leo],
  times: ['20:00'],
});
const poubelles = chore({
  id: 'poubelles',
  title: 'Poubelles',
  turns: 'week',
  days: [1, 4],
  rotation: [jules, leo],
  times: ['20:00'],
});
const table = chore({
  id: 'table',
  title: 'Mettre la table',
  rotation: [leo, laura, jules],
  times: ['19:30'],
});
const chat = chore({
  id: 'chat',
  title: 'Nourrir le chat',
  rotation: [jules, leo],
  times: ['08:00'],
});
const aspi = chore({ id: 'aspi', title: 'Aspirateur', days: [6], rotation: [leo] });
const vieux = chore({ id: 'vieux', title: 'Vieux', rotation: [leo], archived: true });

function household(
  chores = [vaisselle, poubelles, table, chat, aspi, vieux],
  overrides: Override[] = [],
  completions: Completion[] = [],
): Household {
  return { chores, overrides: byKey(overrides), completions: byKey(completions) };
}

test('a swapped day retains the original turn and assigns the replacement', () => {
  const day = date('2026-11-17');
  const key = occurrenceKey('vaisselle', day);
  const home = household(undefined, [{ key, assignee: laura, by: leo }]);
  const swapped = occurrenceOf(home, vaisselle, day)!;
  assert.equal(swapped.turn, leo);
  assert.equal(swapped.assignee, laura);
  assert.equal(occurrenceOf(home, vaisselle, date('2026-11-18'))?.assignee, leo);
  assert.deepEqual(turnNote(swapped, laura), { kind: 'instead-of', member: leo });
});

test('the turn note counts the days of my week, and names theirs otherwise', () => {
  const home = household();
  const mine = occurrenceOf(home, vaisselle, date('2026-11-17'))!;
  const theirs = occurrenceOf(home, poubelles, date('2026-11-19'))!;
  assert.deepEqual(turnNote(mine, leo), { kind: 'my-week', day: 2, of: 7 });
  assert.deepEqual(turnNote(theirs, leo), { kind: 'their-week' });
  assert.deepEqual(turnNote(theirs, jules), { kind: 'my-week', day: 2, of: 2 });
  assert.equal(turnNote(occurrenceOf(home, chat, date('2026-11-16'))!, leo), undefined);
});

test('a week-turn chore that starts mid-week counts only its days from the start', () => {
  const late = chore({ ...vaisselle, start: '2026-11-19' });
  assert.deepEqual(dayOfWeekTurn(late, date('2026-11-19')), { day: 1, of: 4 });
  assert.deepEqual(dayOfWeekTurn(late, date('2026-11-22')), { day: 4, of: 4 });
});

test('a single member has no week-turn note', () => {
  const fixed = chore({ ...vaisselle, rotation: [leo] });
  const occurrence = occurrenceOf(household([fixed]), fixed, date('2026-11-17'))!;
  assert.equal(occurrence.assignee, leo);
  assert.equal(turnNote(occurrence, leo!), undefined);
});

test('a day lists chores in time order, untimed ones last', () => {
  assert.deepEqual(
    occurrencesOn(household(), date('2026-11-21'), date('2026-11-21')).map(
      (occurrence) => occurrence.chore.id,
    ),
    ['chat', 'table', 'vaisselle', 'aspi'],
  );
});

test('the local clock reads the device time', () => {
  assert.equal(localClock(new Date(2026, 10, 17, 9, 5)), '09:05');
  assert.equal(localClock(new Date(2026, 10, 17, 23, 59)), '23:59');
});

test('members who share an initial get two letters, the others one', () => {
  const members = [
    { id: 'a', name: 'Laura', color: 'rose' },
    { id: 'b', name: 'Léo', color: 'ciel' },
    { id: 'c', name: 'élodie', color: 'menthe' },
  ].map((member) => memberSchema.parse(member));
  assert.deepEqual([...memberMarks(members).values()], ['La', 'Lé', 'É']);
  assert.deepEqual([...memberMarks(members.slice(1)).values()], ['L', 'É']);
});
