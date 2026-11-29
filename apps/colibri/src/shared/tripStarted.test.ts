import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { NotificationChange } from './notificationChange.ts';
import { memberSchema } from './records.ts';
import { tripStartedPushes } from './tripStarted.ts';

const laura = memberSchema.parse({ id: 'laura', name: 'Laura', color: 'rose' });
const jules = memberSchema.parse({ id: 'jules', name: 'Jules', color: 'ciel' });
const leo = memberSchema.parse({ id: 'leo', name: 'Léo', color: 'menthe' });
const change: NotificationChange = {
  home: { members: [laura, jules, leo], chores: [], overrides: new Map(), completions: new Map() },
  rows: [],
  before: new Map(),
  memberId: laura.id,
  trip: { hadClaims: false, holders: new Set([laura.id]) },
  now: Date.parse('2026-11-16T22:00:00Z'),
  timeZone: 'America/Puerto_Rico',
};

for (const [name, state, to, title] of [
  ['one shopper', {}, [jules.id, leo.id], '🛒 Laura fait les courses'],
  [
    'two shoppers',
    { trip: { hadClaims: false, holders: new Set([laura.id, jules.id]) } },
    [leo.id],
    '🛒 Laura et Jules font les courses',
  ],
  ['trip already started', { trip: { hadClaims: true, holders: new Set([laura.id]) } }, [], ''],
  ['no live claims after the batch', { trip: { hadClaims: false, holders: new Set() } }, [], ''],
  [
    'everyone is shopping',
    { trip: { hadClaims: false, holders: new Set([laura.id, jules.id, leo.id]) } },
    [],
    '',
  ],
  ['quiet hours', { now: Date.parse('2026-11-17T02:00:00Z') }, [], ''],
] as const) {
  test(`trip started: ${name}`, () => {
    assert.deepEqual(
      tripStartedPushes({ ...change, ...state }),
      to.map((member) => ({
        to: member,
        push: { title, body: 'Ajoute ce qui manque à la liste.', url: '/courses' },
      })),
    );
  });
}
