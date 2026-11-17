import assert from 'node:assert/strict';
import { test } from 'node:test';

import { byKey, localClock } from './plan.ts';
import type { Household } from './plan.ts';
import { choreSchema, memberSchema, parseIsoDate } from './records.ts';
import type { Completion, Override } from './records.ts';
import { dayOfWeekTurn, dayTimeline, memberMarks, nowIndex, turnNote, weekPlan } from './roster.ts';
import { isoWeek, occurrenceKey } from './rotation.ts';

const date = parseIsoDate;
const [laura, jules, leo] = [
  { id: 'laura', name: 'Laura', color: 'rose' },
  { id: 'jules', name: 'Jules', color: 'ciel' },
  { id: 'moi', name: 'Moi', color: 'menthe' },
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

test('the roster puts my week first and lines each day up from Monday', () => {
  const plan = weekPlan(household(), date('2026-11-18'), leo);
  assert.equal(plan.dates[0], '2026-11-16');
  assert.deepEqual(
    plan.roster.map((line) => [line.chore.id, line.owner]),
    [
      ['vaisselle', leo],
      ['poubelles', jules],
    ],
  );
  const days = plan.roster[1]!.days.map((occurrence) => occurrence[0]?.date ?? null);
  assert.deepEqual(days, ['2026-11-16', null, null, '2026-11-19', null, null, null]);
});

test('per-turn chores go to their own group, most frequent first, archived ones left out', () => {
  const plan = weekPlan(household(), date('2026-11-16'), leo);
  assert.deepEqual(
    plan.turns.map((row) => row.chore.id),
    ['chat', 'table', 'aspi'],
  );
});

test('a chore with no day in the week is not in it', () => {
  const later = chore({ ...poubelles, id: 'later', start: '2026-11-20' });
  assert.deepEqual(
    weekPlan(household([later]), date('2026-11-16'), leo).roster.map((line) => line.chore.id),
    [],
  );
});

test('a swapped day keeps the week owner on the line and the swapped-in member on the day', () => {
  const day = date('2026-11-17');
  const key = occurrenceKey('vaisselle', day);
  const plan = weekPlan(household(undefined, [{ key, assignee: laura, by: leo }]), day, leo);
  const line = plan.roster[0]!;
  assert.equal(line.owner, leo);
  assert.equal(line.days[1][0]?.assignee, laura);
  assert.equal(line.days[2][0]?.assignee, leo);
  assert.deepEqual(turnNote(line.days[1][0]!, laura), { kind: 'instead-of', member: leo });
});

test('the turn note counts the days of my week, and names theirs otherwise', () => {
  const plan = weekPlan(household(), date('2026-11-16'), leo);
  const [mine, theirs] = plan.roster;
  assert.deepEqual(turnNote(mine!.days[1][0]!, leo), { kind: 'my-week', day: 2, of: 7 });
  assert.deepEqual(turnNote(theirs!.days[3][0]!, leo), { kind: 'their-week' });
  assert.deepEqual(turnNote(theirs!.days[3][0]!, jules), { kind: 'my-week', day: 2, of: 2 });
  assert.equal(turnNote(plan.turns[0]!.days[0][0]!, leo), undefined);
});

test('a week-turn chore that starts mid-week counts only its days from the start', () => {
  const late = chore({ ...vaisselle, start: '2026-11-19' });
  assert.deepEqual(dayOfWeekTurn(late, date('2026-11-19')), { day: 1, of: 4 });
  assert.deepEqual(dayOfWeekTurn(late, date('2026-11-22')), { day: 4, of: 4 });
});

test('the timeline keeps time order and sets untimed chores apart', () => {
  const { timed, untimed } = dayTimeline(household(), date('2026-11-21'));
  assert.deepEqual(
    timed.map((occurrence) => occurrence.chore.id),
    ['chat', 'table', 'vaisselle'],
  );
  assert.deepEqual(
    untimed.map((occurrence) => occurrence.chore.id),
    ['aspi'],
  );
});

test('the now line sits after every chore at or before the clock', () => {
  const { timed } = dayTimeline(household(), date('2026-11-16'));
  assert.deepEqual(
    timed.map((occurrence) => occurrence.time),
    ['08:00', '19:30', '20:00', '20:00'],
  );
  assert.equal(nowIndex(timed, '07:59'), 0);
  assert.equal(nowIndex(timed, '08:00'), 1);
  assert.equal(nowIndex(timed, '14:20'), 1);
  assert.equal(nowIndex(timed, '20:00'), 4);
  assert.equal(nowIndex(timed, '23:59'), 4);
  assert.equal(nowIndex([], '12:00'), 0);
});

test('members who share an initial get two letters, the others one', () => {
  const members = [
    { id: 'a', name: 'Laura', color: 'rose' },
    { id: 'b', name: 'Moi', color: 'ciel' },
    { id: 'c', name: 'élodie', color: 'menthe' },
  ].map((member) => memberSchema.parse(member));
  assert.deepEqual([...memberMarks(members).values()], ['Ma', 'Mo', 'É']);
  assert.deepEqual([...memberMarks(members.slice(1)).values()], ['M', 'É']);
});

test('the local clock reads the device time', () => {
  assert.equal(localClock(new Date(2026, 10, 17, 9, 5)), '09:05');
  assert.equal(localClock(new Date(2026, 10, 17, 23, 59)), '23:59');
});

test('week numbers follow ISO 8601 across year ends', () => {
  assert.equal(isoWeek(date('2026-11-17')), 47);
  assert.equal(isoWeek(date('2026-01-01')), 1);
  assert.equal(isoWeek(date('2027-01-01')), 53);
  assert.equal(isoWeek(date('2024-12-30')), 1);
  assert.equal(isoWeek(date('2021-01-03')), 53);
});
