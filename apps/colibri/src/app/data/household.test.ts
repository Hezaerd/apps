import assert from 'node:assert/strict';
import { test } from 'node:test';

import { occurrenceOf } from '../../shared/plan.ts';
import { choreSchema, memberIdSchema } from '../../shared/records.ts';
import type { Completion, OccurrenceKey } from '../../shared/records.ts';
import type { HomeData } from './db.ts';
import { toggleDone } from './household.ts';

test('the client records the device day when ticking a future occurrence', (t) => {
  const now = new Date(2026, 10, 17, 23, 59);
  t.mock.timers.enable({ apis: ['Date'], now });
  const me = memberIdSchema.parse('moi');
  const chore = choreSchema.parse({
    id: 'lawn',
    title: 'Tondre la pelouse',
    emoji: '🌱',
    schedule: { kind: 'free', every: 2 },
    start: '2026-11-19',
    rotation: [me],
    times: [null],
    remind: false,
    archived: false,
  });
  const completions = new Map<OccurrenceKey, Completion>();
  const home = { chores: [chore], completions, overrides: new Map() };
  const data = {
    completions: {
      insert: (row: Completion) => completions.set(row.key, row),
      delete: (key: OccurrenceKey) => completions.delete(key),
    },
  } as unknown as HomeData;
  const pending = occurrenceOf(home, chore, chore.start);
  assert.ok(pending);
  toggleDone(data, pending, me);
  assert.deepEqual(completions.get(pending.key), {
    key: 'lawn:2026-11-19',
    by: me,
    at: now.getTime(),
    on: '2026-11-17',
  });
  const done = occurrenceOf(home, chore, chore.start);
  assert.ok(done?.completion);
  toggleDone(data, done, me);
  assert.equal(completions.size, 0);
});
