import assert from 'node:assert/strict';
import { test } from 'node:test';

import { doneForYouPushes } from './doneForYou.ts';
import { rowKey } from './notificationChange.ts';
import type { NotificationChange } from './notificationChange.ts';
import { choreSchema, memberIdSchema, memberSchema, parseOccurrenceKey } from './records.ts';

const laura = memberSchema.parse({ id: 'laura', name: 'Laura', color: 'rose' });
const jules = memberSchema.parse({ id: 'jules', name: 'Jules', color: 'ciel' });
const leo = memberSchema.parse({ id: 'moi', name: 'Moi', color: 'menthe' });
const guest = memberIdSchema.parse('guest');
const key = parseOccurrenceKey('table:2026-11-16');
const chore = choreSchema.parse({
  id: 'table',
  title: 'Mettre la table',
  emoji: '🍴',
  days: [1],
  start: '2026-11-16',
  rotation: [laura.id],
  times: ['19:30'],
  remind: true,
  archived: false,
});
const home: NotificationChange['home'] = {
  members: [laura, jules, leo],
  chores: [chore],
  overrides: new Map(),
  completions: new Map(),
};
const now = Date.parse('2026-11-16T22:00:00Z');
const row = { c: 'completions', k: key, v: { key, by: jules.id, at: now }, u: now, s: 1 };
const change: NotificationChange = {
  home,
  rows: [row],
  before: new Map(),
  memberId: jules.id,
  trip: null,
  now,
  timeZone: 'America/Puerto_Rico',
};

for (const [name, state, expected] of [
  ['assigned to someone else', {}, [laura.id, 'Jules']],
  [
    'recreates a deleted completion',
    { before: new Map([[rowKey(row), null]]) },
    [laura.id, 'Jules'],
  ],
  [
    'uses a swap',
    { home: { ...home, overrides: new Map([[key, { key, assignee: leo.id, by: jules.id }]]) } },
    [leo.id, 'Jules'],
  ],
  ['unknown sender', { rows: [{ ...row, v: { ...row.v, by: guest } }] }, [laura.id, "Quelqu'un"]],
  ['duplicate in one batch', { rows: [row, { ...row, s: 2 }] }, [laura.id, 'Jules']],
  ['already done', { before: new Map([[rowKey(row), row.v]]) }, null],
  ['unticked', { rows: [row, { ...row, v: null, s: 2 }] }, null],
  ['own chore', { rows: [{ ...row, v: { ...row.v, by: laura.id } }] }, null],
  ['unassigned', { home: { ...home, chores: [{ ...chore, rotation: [] }] } }, null],
  ['missing occurrence', { home: { ...home, chores: [] } }, null],
  ['quiet hours', { now: Date.parse('2026-11-17T02:00:00Z') }, null],
] as const) {
  test(`done for you: ${name}`, () => {
    assert.deepEqual(
      doneForYouPushes({ ...change, ...state }),
      expected
        ? [
            {
              to: expected[0],
              push: {
                title: '🍴 Mettre la table',
                body: `${expected[1]} l'a fait à ta place`,
                url: '/?open=table%3A2026-11-16',
              },
            },
          ]
        : [],
    );
  });
}
