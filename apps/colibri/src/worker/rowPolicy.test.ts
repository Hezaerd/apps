import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DELETED, hashRow, mergeRemote } from '@hezaerd/sync/rows';
import type { SyncRow } from '@hezaerd/sync/protocol';
import { memberIdSchema } from '../shared/records.ts';
import { refusedReply } from '@hezaerd/sync/server';

import { refusalOf } from './rowPolicy.ts';

const laura = memberIdSchema.parse('laura');
const leo = memberIdSchema.parse('leo');
const key = 'vaisselle:2026-11-16';

const completion = (v: Record<string, unknown> | null, k = key): SyncRow => ({
  c: 'completions',
  k,
  v,
  u: 1000,
});

test('a member ticks a chore as done by themselves', () => {
  assert.equal(refusalOf(completion({ key, by: leo, at: 1000 }), leo), null);
});

test('a member cannot tick a chore as done by someone else', () => {
  assert.equal(refusalOf(completion({ key, by: laura, at: 1000 }), leo), 'forged_by');
  assert.equal(
    refusalOf({ c: 'overrides', k: key, v: { key, assignee: leo, by: laura }, u: 1 }, leo),
    'forged_by',
  );
});

test('any member may untick, whoever ticked', () => {
  assert.equal(refusalOf(completion(null), leo), null);
  assert.equal(refusalOf({ c: 'overrides', k: key, v: null, u: 1 }, laura), null);
});

test('a row stored under another key is refused', () => {
  assert.equal(
    refusalOf(completion({ key, by: leo, at: 1000 }, 'linge:2026-11-16'), leo),
    'wrong_key',
  );
  const chore = {
    id: 'linge',
    title: 'Linge',
    emoji: '🧺',
    days: [1],
    start: '2026-11-16',
    rotation: [leo],
    remind: false,
    archived: false,
  };
  assert.equal(refusalOf({ c: 'chores', k: 'linge', v: chore, u: 1 }, leo), null);
  assert.equal(refusalOf({ c: 'chores', k: 'vaisselle', v: chore, u: 1 }, leo), 'wrong_key');
});

test('a row that does not match its schema is refused', () => {
  assert.equal(refusalOf(completion({ key, by: leo }), leo), 'invalid');
});

test('an unknown collection is refused, inherited names included', () => {
  for (const c of ['tasks', 'constructor', '__proto__', 'toString']) {
    assert.equal(refusalOf({ c, k: 'x', v: { id: 'x' }, u: 1 }, leo), 'unknown_collection');
    assert.equal(refusalOf({ c, k: 'x', v: null, u: 1 }, leo), 'unknown_collection');
  }
});

test('devices never write members, not even a delete', () => {
  const me = { id: leo, name: 'Léo', color: 'ciel' };
  assert.equal(refusalOf({ c: 'members', k: leo, v: me, u: 1 }, leo), 'server_only');
  assert.equal(refusalOf({ c: 'members', k: leo, v: null, u: 1 }, leo), 'server_only');
});

test('a refused row is answered with what the server holds, so the device takes it', () => {
  const pushed = completion({ key, by: laura, at: 5000 });
  pushed.u = 5000;
  const local = hashRow(pushed.v!);
  const dirty = { hash: null, updatedAt: pushed.u };

  const nothing = refusedReply(pushed, undefined);
  assert.deepEqual(nothing, { c: 'completions', k: key, v: null, u: 5000, s: 0 });
  assert.equal(mergeRemote(dirty, local, DELETED, nothing.u), 'take-remote');

  const stored = { c: 'completions', k: key, v: { key, by: leo, at: 10 }, u: 10, s: 7 };
  const older = refusedReply(pushed, stored);
  assert.deepEqual(older, { ...stored, u: 5000 });
  assert.equal(mergeRemote(dirty, local, hashRow(stored.v), older.u), 'take-remote');
});
test('any member may edit groceries and assign claims, with matching keys', () => {
  for (const row of [
    {
      c: 'groceries',
      k: 'lait',
      v: { id: 'lait', name: 'Lait', aisle: 'frais', status: 'needed', by: laura },
      u: 1,
    },
    { c: 'claims', k: 'frais', v: { aisle: 'frais', by: laura }, u: 1 },
  ]) {
    assert.equal(refusalOf(row, leo), null);
    assert.equal(refusalOf(row, laura), null);
    assert.equal(refusalOf({ ...row, k: 'wrong' }, leo), 'wrong_key');
  }
});
