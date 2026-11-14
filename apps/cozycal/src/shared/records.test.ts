import assert from 'node:assert/strict';
import { test } from 'node:test';

import { COLLECTIONS, IsoDate, dayIn, rowKey } from './records.ts';
import type { CollectionName } from './records.ts';

/** One row per collection, shaped as the app writes it today. */
const WRITTEN_BY_THE_APP: Record<CollectionName, Record<string, unknown>> = {
  tasks: { id: 't1', date: '2026-11-14', title: 'Lire', done: false, priority: 2, createdAt: 1 },
  subjects: { id: 's1', name: 'Maths', color: 'mint', createdAt: 1 },
  blocks: {
    id: 'b1',
    date: '2026-11-14',
    start: 840,
    end: 900,
    title: '',
    subjectId: 's1',
    remind: true,
  },
  dayNotes: { date: '2026-11-14', mood: null, proud: '', grateful: '', brainDump: '' },
  sessions: {
    id: 'x1',
    date: '2026-11-14',
    subjectId: null,
    blockId: null,
    title: 'Révision',
    startedAt: 1,
    endedAt: null,
    pausedAt: null,
    pausedMs: 0,
    targetEnd: null,
    done: false,
  },
  decorations: {
    id: 'd1',
    page: 'day:2026-11-14',
    kind: 'sticker',
    source: 'builtin:star',
    x: 10,
    y: 20,
    width: 100,
    height: 100,
    rotation: -4,
    z: 1,
  },
  assets: { id: 'a1', kind: 'photo', width: 640, height: 480, createdAt: 1 },
  settings: { id: 'me', theme: 'menthe' },
  strokes: {
    id: 'k1',
    page: 'week:2026-W46',
    points: [0, 0, 5, 5],
    color: '#333',
    width: 3,
    createdAt: 1,
  },
};

test('every row the app writes passes its collection schema', () => {
  for (const [name, row] of Object.entries(WRITTEN_BY_THE_APP)) {
    const result = COLLECTIONS[name as CollectionName].schema.safeParse(row);
    assert.ok(result.success, `${name}: ${result.error?.message}`);
  }
});

test('a block from before reminders existed still parses', () => {
  const { remind: _, ...legacy } = WRITTEN_BY_THE_APP.blocks;
  assert.ok(COLLECTIONS.blocks.schema.safeParse(legacy).success);
});

test('a field a newer app version added survives a parse', () => {
  const parsed = COLLECTIONS.tasks.schema.parse({ ...WRITTEN_BY_THE_APP.tasks, colour: 'red' });
  assert.equal((parsed as Record<string, unknown>).colour, 'red');
});

test('a block that ends before it starts, or a task on no real day, is refused', () => {
  assert.ok(
    !COLLECTIONS.blocks.schema.safeParse({ ...WRITTEN_BY_THE_APP.blocks, end: 840 }).success,
  );
  assert.ok(!IsoDate.safeParse('2026-02-30').success);
  assert.ok(!IsoDate.safeParse('2026-2-3').success);
  assert.ok(IsoDate.safeParse('2028-02-29').success);
});

test('the row key is the id, or the date for a day note', () => {
  assert.equal(
    rowKey('dayNotes', COLLECTIONS.dayNotes.schema.parse(WRITTEN_BY_THE_APP.dayNotes)),
    '2026-11-14',
  );
  assert.equal(rowKey('tasks', COLLECTIONS.tasks.schema.parse(WRITTEN_BY_THE_APP.tasks)), 't1');
});

test('the day of an instant follows their time zone, across the autumn clock change', () => {
  // 2026-10-25 01:30 UTC is 03:30 in Paris after the change, and still the 24th in New York.
  const instant = Date.UTC(2026, 9, 25, 1, 30);
  assert.equal(dayIn(instant, 'Europe/Paris'), '2026-10-25');
  assert.equal(dayIn(instant, 'America/New_York'), '2026-10-24');
  assert.equal(dayIn(Date.UTC(2026, 9, 24, 22, 30), 'Europe/Paris'), '2026-10-25');
});
