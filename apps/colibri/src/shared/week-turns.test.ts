import assert from 'node:assert/strict';
import { test } from 'node:test';

import { decideNudge } from './nudges.ts';
import { byKey, occurrenceOf } from './plan.ts';
import { choreSchema, memberSchema, parseIsoDate } from './records.ts';
import { planReminders, zonedTime } from './reminders.ts';
import { addDays, occurrenceKey, shiftWeekOwner, turnOf, weekOwnerOf } from './rotation.ts';

const date = parseIsoDate;
const members = ['a', 'b', 'c'].map((id) => memberSchema.parse({ id, name: id, color: 'rose' }));
const [a, b, c] = members.map((member) => member.id);
const old = {
  id: 'table',
  title: 'Table',
  emoji: '🍴',
  days: [0, 1, 2, 3, 4, 5, 6],
  start: '2026-11-02',
  rotation: [a, b, c],
  times: ['19:30'],
  remind: true,
  archived: false,
};
const weekly = choreSchema.parse({ ...old, turns: 'week' });
const home = (chore = weekly) => ({
  chores: [chore],
  members,
  overrides: new Map(),
  completions: new Map(),
});

test('three members own four whole Monday to Sunday weeks', () => {
  for (let week = 0; week < 4; week += 1) {
    for (let day = 0; day < 7; day += 1) {
      assert.equal(turnOf(weekly, addDays(weekly.start, week * 7 + day)), [a, b, c, a][week]);
    }
  }
  assert.equal(occurrenceOf(home(), weekly, date('2026-11-01')), undefined);
});

test('week turns cross the year boundary on Monday', () => {
  const chore = { ...weekly, start: date('2026-12-28') };
  for (let offset = 0; offset < 7; offset += 1)
    assert.equal(turnOf(chore, addDays(chore.start, offset)), a);
  assert.equal(turnOf(chore, date('2027-01-04')), b);
});

test('a midweek start anchors week zero to its Monday', () => {
  const chore = { ...weekly, start: date('2026-11-04') };
  assert.equal(weekOwnerOf(chore, date('2026-11-02')), a);
  assert.equal(occurrenceOf(home(chore), chore, date('2026-11-03')), undefined);
  assert.equal(turnOf(chore, date('2026-11-08')), a);
  assert.equal(turnOf(chore, date('2026-11-09')), b);
});

test('weekday edits preserve ownership and still restrict occurrences', () => {
  for (const days of [[1], [1, 3], [3]]) {
    const chore = choreSchema.parse({ ...weekly, days });
    assert.equal(weekOwnerOf(chore, date('2026-11-11')), b);
    assert.equal(
      occurrenceOf(home(chore), chore, date('2026-11-11'))?.turn,
      days.includes(3) ? b : undefined,
    );
  }
});

test('a one day override wins without changing the rest of the week or completion credit', () => {
  const day = date('2026-11-10');
  const key = occurrenceKey(weekly.id, day);
  const overrides = byKey([{ key, assignee: c!, by: a! }]);
  const completions = byKey([{ key, by: a!, at: 1 }]);
  const swapped = { ...home(), overrides, completions };
  const occurrence = occurrenceOf(swapped, weekly, day);
  assert.equal(occurrence?.assignee, c);
  assert.equal(occurrenceOf(swapped, weekly, addDays(day, 1))?.assignee, b);
  assert.equal(occurrence?.completion?.by, a);
});

test('an old row defaults to occurrence turns and retains its reminder plan', () => {
  const legacy = choreSchema.parse(old);
  assert.equal(legacy.turns, 'each');
  assert.deepEqual(
    [0, 1, 2, 3].map((offset) => turnOf(legacy, addDays(legacy.start, offset))),
    [a, b, c, a],
  );
  const at = zonedTime(date('2026-11-03'), '19:30', 'Europe/Paris');
  const result = planReminders(home(legacy), 'Europe/Paris', at, at - 60_000);
  assert.deepEqual(
    result,
    planReminders(home({ ...legacy, turns: 'each' }), 'Europe/Paris', at, at - 60_000),
  );
  assert.equal(result.due[0]?.to, b);
  assert.equal(result.due[0]?.at, at);
});

test('reminders and nudges target the week owner', () => {
  const day = date('2026-11-11');
  const at = zonedTime(day, '19:30', 'Europe/Paris');
  assert.equal(planReminders(home(), 'Europe/Paris', at, at - 60_000).due[0]?.to, b);
  const decision = decideNudge(home(), {
    key: occurrenceKey(weekly.id, day),
    from: a!,
    now: at,
    timeZone: 'Europe/Paris',
    reachable: new Set(members.map((m) => m.id)),
    last: undefined,
  });
  assert.equal(decision.ok, true);
  if (decision.ok) assert.equal(decision.nudge.to, b);
});

test('an unassigned occurrence cannot be nudged', () => {
  const chore = { ...weekly, rotation: [] };
  const day = date('2026-11-11');
  const key = occurrenceKey(chore.id, day);
  const request = {
    key,
    from: a!,
    now: zonedTime(day, '19:30', 'Europe/Paris'),
    timeZone: 'Europe/Paris',
    reachable: new Set(members.map((member) => member.id)),
    last: undefined,
  };
  assert.equal(weekOwnerOf(chore, day), null);
  assert.deepEqual(decideNudge(home(chore), request), { ok: false, code: 'unassigned' });
  const taken = { ...home(chore), overrides: byKey([{ key, assignee: b!, by: b! }]) };
  const decision = decideNudge(taken, request);
  assert.ok(decision.ok);
  assert.equal(decision.nudge.to, b);
});

test('shifting selects the current owner and preserves cyclic order without mutation', () => {
  for (const day of ['2026-11-02', '2026-11-11', '2026-11-20', '2026-10-30']) {
    for (const member of members) {
      const shifted = shiftWeekOwner(weekly, date(day), member.id);
      assert.notEqual(shifted, weekly);
      assert.equal(weekOwnerOf(shifted, date(day)), member.id);
      assert.equal(
        weekOwnerOf(shifted, addDays(date(day), 7)),
        weekly.rotation[(weekly.rotation.indexOf(member.id) + 1) % 3],
      );
    }
  }
  assert.deepEqual(weekly.rotation, [a, b, c]);
});
