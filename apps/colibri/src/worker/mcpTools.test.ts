import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_EMOJI } from '../shared/emoji.ts';
import { byKey } from '../shared/plan.ts';
import {
  choreSchema,
  completionSchema,
  memberIdSchema,
  overrideSchema,
} from '../shared/records.ts';
import type { Grocery } from '../shared/records.ts';
import { mcpTools, ToolError } from './mcpTools.ts';

const me = memberIdSchema.parse('leo');
const other = memberIdSchema.parse('laura');
const chore = choreSchema.parse({
  id: 'table',
  title: 'Mettre la table',
  emoji: '🍴',
  days: [0, 1, 2, 3, 4, 5, 6],
  start: '2026-11-16',
  times: ['08:00', '19:00'],
  turns: 'week',
  rotation: [other, me],
  remind: true,
  archived: false,
});
const milk: Grocery = {
  id: 'lait',
  name: 'Lait',
  aisle: 'boissons',
  status: 'stocked',
  qty: '1 L',
  by: other,
};
const bread: Grocery = {
  id: 'pain',
  name: 'Pain',
  aisle: 'boulangerie',
  status: 'needed',
  qty: '2',
  by: other,
};
const ctx = {
  me,
  householdName: 'La maison',
  now: Date.parse('2026-11-18T01:00:00Z'),
  snapshot: {
    timeZone: 'America/Puerto_Rico',
    groceries: [milk, bread],
    claims: [],
    household: {
      members: [
        { id: me, name: 'Léo', color: 'menthe' },
        { id: other, name: 'Laura', color: 'rose' },
      ] as const,
      chores: [chore, { ...chore, id: 'archive', archived: true }],
      overrides: byKey([
        overrideSchema.parse({ key: 'table:2026-11-17:1', assignee: me, by: other }),
      ]),
      completions: byKey([completionSchema.parse({ key: 'table:2026-11-17:1', by: other, at: 1 })]),
    },
  },
};

test('household and day use the household zone, swaps and completion authors', () => {
  assert.deepEqual(mcpTools.get_household.run(ctx, {}).data, {
    name: 'La maison',
    timeZone: 'America/Puerto_Rico',
    today: '2026-11-17',
    members: [
      { id: me, name: 'Léo', isMe: true },
      { id: other, name: 'Laura', isMe: false },
    ],
  });
  assert.deepEqual(mcpTools.get_day.run(ctx, {}).data, {
    date: '2026-11-17',
    occurrences: [
      {
        key: 'table:2026-11-17',
        title: chore.title,
        emoji: chore.emoji,
        time: '08:00',
        assignee: 'Laura',
        isMine: false,
        done: false,
        doneBy: null,
        state: 'open',
      },
      {
        key: 'table:2026-11-17:1',
        title: chore.title,
        emoji: chore.emoji,
        time: '19:00',
        assignee: 'Léo',
        isMine: true,
        done: true,
        doneBy: 'Laura',
        state: 'done',
      },
    ],
  });
  const past = mcpTools.get_day.run(ctx, { date: '2026-11-16' }).data.occurrences as {
    state: string;
  }[];
  assert.ok(past.every(({ state }) => state === 'late'));
  assert.deepEqual(mcpTools.list_chores.run(ctx, {}).data.chores, [
    {
      id: chore.id,
      title: chore.title,
      emoji: chore.emoji,
      schedule: chore.schedule,
      times: chore.times,
      turns: chore.turns,
      rotation: ['Laura', 'Léo'],
      due: null,
    },
  ]);
});

test('create_chore saves a weekly chore without fixed days and rotates everyone by default', () => {
  const { data, writes } = mcpTools.create_chore.run(ctx, {
    title: 'Nettoyage des sols',
    schedule: { kind: 'free', every: 1 },
  });
  const created = choreSchema.parse(writes?.[0]?.v);
  assert.match(created.id, /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/);
  assert.deepEqual(writes, [{ c: 'chores', k: created.id, v: created }]);
  assert.deepEqual(created, {
    id: created.id,
    title: 'Nettoyage des sols',
    emoji: DEFAULT_EMOJI,
    schedule: { kind: 'free', every: 1 },
    start: '2026-11-17',
    rotation: [me, other],
    times: [null],
    turns: 'each',
    remind: false,
    archived: false,
  });
  assert.deepEqual(data.chore, {
    id: created.id,
    title: created.title,
    emoji: DEFAULT_EMOJI,
    schedule: created.schedule,
    rotation: ['Léo', 'Laura'],
    times: [null],
    turns: 'each',
    due: { date: '2026-11-17', key: `${created.id}:2026-11-17` },
  });
});

test('create_chore rejects unknown or duplicate rotation IDs and multiple times on a free schedule', () => {
  const input = { title: 'Nettoyage des sols', schedule: { kind: 'free', every: 1 } };
  assert.throws(() => mcpTools.create_chore.run(ctx, { ...input, rotation: ['unknown'] }), {
    constructor: ToolError,
    message: /unknown/,
  });
  assert.throws(() => mcpTools.create_chore.run(ctx, { ...input, rotation: [me, me] }), {
    constructor: ToolError,
    message: /Duplicate rotation member/,
  });
  assert.throws(() => mcpTools.create_chore.run(ctx, { ...input, times: ['08:00', '19:00'] }), {
    constructor: ToolError,
    message: /^times: /,
  });
});

test('update_chore trims a new title and preserves omitted fields', () => {
  const { data, writes } = mcpTools.update_chore.run(ctx, {
    id: chore.id,
    title: '  Dresser la table  ',
  });
  assert.deepEqual(writes, [
    { c: 'chores', k: chore.id, v: { ...chore, title: 'Dresser la table' } },
  ]);
  assert.equal((data.chore as { title: string }).title, 'Dresser la table');
});

test('update_chore moves the start of a new two-week schedule to the next fixed day', () => {
  const schedule = { kind: 'days', days: [5], every: 2 };
  assert.deepEqual(mcpTools.update_chore.run(ctx, { id: chore.id, schedule }).writes, [
    { c: 'chores', k: chore.id, v: { ...chore, schedule, start: '2026-11-20' } },
  ]);
});

test('update_chore keeps the first saved time when switching to a free schedule', () => {
  const schedule = { kind: 'free', every: 1 };
  assert.deepEqual(mcpTools.update_chore.run(ctx, { id: chore.id, schedule }).writes, [
    { c: 'chores', k: chore.id, v: { ...chore, schedule, times: ['08:00'], turns: 'each' } },
  ]);
});

test('update_chore archives and restores chores', () => {
  assert.deepEqual(mcpTools.update_chore.run(ctx, { id: chore.id, archived: true }).writes, [
    { c: 'chores', k: chore.id, v: { ...chore, archived: true } },
  ]);
  assert.deepEqual(mcpTools.update_chore.run(ctx, { id: 'archive', archived: false }).writes, [
    { c: 'chores', k: 'archive', v: { ...chore, id: 'archive' } },
  ]);
});

test('update_chore skips unchanged writes and rejects unknown chores', () => {
  assert.equal(mcpTools.update_chore.run(ctx, { id: chore.id }).writes, undefined);
  assert.equal(
    mcpTools.update_chore.run(ctx, { id: chore.id, schedule: chore.schedule }).writes,
    undefined,
  );
  assert.throws(() => mcpTools.update_chore.run(ctx, { id: 'unknown' }), {
    constructor: ToolError,
    message: 'Unknown chore.',
  });
});

test('completion writes act as the member and verify the occurrence key', () => {
  const key = 'table:2026-11-17:1';
  assert.deepEqual(mcpTools.complete_chore.run(ctx, { key }).writes, [
    { c: 'completions', k: key, v: { key, by: me, at: ctx.now, on: '2026-11-17' } },
  ]);
  assert.deepEqual(mcpTools.complete_chore.run(ctx, { key, done: false }).writes, [
    { c: 'completions', k: key, v: null },
  ]);
  assert.throws(
    () => mcpTools.complete_chore.run(ctx, { key: 'table:2026-11-17:2' }),
    /Unknown chore/,
  );
  assert.equal(mcpTools.nudge.run(ctx, { key }).nudge, key);
});

test('MCP can tick a free occurrence ahead and undo it by key after it moves', () => {
  const free = choreSchema.parse({
    ...chore,
    id: 'lawn',
    start: '2026-11-19',
    schedule: { kind: 'free', every: 2 },
    times: [null],
  });
  const key = 'lawn:2026-11-19';
  const household = { ...ctx.snapshot.household, chores: [free] };
  const before = { ...ctx, snapshot: { ...ctx.snapshot, household } };
  const dueOf = (context: typeof before) =>
    (mcpTools.list_chores.run(context, {}).data.chores as { due?: unknown }[])[0]?.due;
  assert.deepEqual(dueOf(before), { date: '2026-11-19', key });
  assert.deepEqual(mcpTools.get_day.run(before, {}).data.occurrences, []);
  assert.equal(
    (mcpTools.get_day.run(before, { date: free.start }).data.occurrences as { key: string }[])[0]
      ?.key,
    key,
  );
  const { writes } = mcpTools.complete_chore.run(before, { key });
  const tick = completionSchema.parse(writes?.[0]?.v);
  assert.equal(tick.on, '2026-11-17');
  const after = {
    ...before,
    snapshot: {
      ...before.snapshot,
      household: { ...household, completions: byKey([tick]) },
    },
  };
  assert.equal(
    (mcpTools.get_day.run(after, {}).data.occurrences as { state: string }[])[0]?.state,
    'done',
  );
  assert.deepEqual(dueOf(after), { date: '2026-12-01', key: 'lawn:2026-12-01' });
  assert.deepEqual(mcpTools.get_day.run(after, { date: free.start }).data.occurrences, []);
  assert.equal(
    mcpTools.complete_chore.run({ ...after, now: ctx.now + 86_400_000 }, { key }).writes,
    undefined,
  );
  assert.deepEqual(mcpTools.complete_chore.run(after, { key, done: false }).writes, [
    { c: 'completions', k: key, v: null },
  ]);
});

test('groceries deduplicate normalized ids, remember aisles and keep needed quantities', () => {
  assert.deepEqual(mcpTools.list_groceries.run(ctx, {}).data.items, [bread]);
  assert.deepEqual(mcpTools.list_groceries.run(ctx, { include_stocked: true }).data.items, [
    milk,
    bread,
  ]);
  const items = [{ name: ' Páin ' }, { name: 'Lait', qty: ' 2 L ' }, { name: 'Pomme' }];
  const { data, writes } = mcpTools.add_groceries.run(ctx, { items });
  const newMilk = { ...milk, qty: '2 L', status: 'needed', by: me };
  const apple = {
    id: 'pomme',
    name: 'Pomme',
    aisle: 'fruits-legumes',
    qty: undefined,
    status: 'needed',
    by: me,
  };
  assert.deepEqual(data.items, [bread, newMilk, apple]);
  assert.deepEqual(writes, [
    { c: 'groceries', k: milk.id, v: newMilk },
    { c: 'groceries', k: apple.id, v: apple },
  ]);
  assert.deepEqual(mcpTools.update_grocery.run(ctx, { id: bread.id, status: 'cart' }).writes, [
    { c: 'groceries', k: bread.id, v: { ...bread, status: 'cart', by: me } },
  ]);
});
