import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DELETED, hashRow, isDirty, mergeRemote, plainRow } from './rows.ts';

test('a row hashes the same whatever order its fields are in', () => {
  assert.equal(
    hashRow({ id: 'a', title: 'x', done: false }),
    hashRow({ done: false, title: 'x', id: 'a' }),
  );
});

test('any change of content changes the hash', () => {
  const base = hashRow({ id: 'a', title: 'x', points: [1, 2, 3] });
  assert.notEqual(base, hashRow({ id: 'a', title: 'y', points: [1, 2, 3] }));
  assert.notEqual(base, hashRow({ id: 'a', title: 'x', points: [1, 3, 2] }));
});

test('bookkeeping fields added by the local database do not sync', () => {
  const row = { id: 'a', title: 'x', $synced: true, $origin: 'local' };
  assert.deepEqual(plainRow(row), { id: 'a', title: 'x' });
  assert.equal(hashRow(row), hashRow({ id: 'a', title: 'x' }));
});

test('a row is dirty until the server holds the same version', () => {
  assert.equal(isDirty(undefined, 'h1'), true);
  assert.equal(isDirty({ hash: null, updatedAt: 5 }, 'h1'), true);
  assert.equal(isDirty({ hash: 'h1', updatedAt: 5 }, 'h1'), false);
  assert.equal(isDirty({ hash: 'h1', updatedAt: 5 }, 'h2'), true);
});

test('an edit back to the contents the server holds is dirty until the server has its time', () => {
  assert.equal(isDirty({ hash: 'h1', updatedAt: 9, serverAt: 5 }, 'h1'), true);
  assert.equal(isDirty({ hash: 'h1', updatedAt: 9, serverAt: 9 }, 'h1'), false);
});

test('meta saved before serverAt existed compares contents only', () => {
  assert.equal(isDirty({ hash: 'h1', updatedAt: 9 }, 'h1'), false);
});

test('a row deleted here is dirty until the server has deleted it too', () => {
  assert.equal(isDirty({ hash: 'h1', updatedAt: 5 }, DELETED), true);
  assert.equal(isDirty({ hash: DELETED, updatedAt: 5 }, DELETED), false);
  assert.equal(isDirty(undefined, DELETED), false);
});

test('a remote version replaces a clean local row', () => {
  assert.equal(mergeRemote({ hash: 'h1', updatedAt: 5 }, 'h1', 'h2', 9), 'take-remote');
  assert.equal(mergeRemote(undefined, DELETED, 'h2', 9), 'take-remote');
});

test('an unsent local change wins only when it is the newer one', () => {
  assert.equal(mergeRemote({ hash: 'h1', updatedAt: 12 }, 'h3', 'h2', 9), 'keep-local');
  assert.equal(mergeRemote({ hash: 'h1', updatedAt: 7 }, 'h3', 'h2', 9), 'take-remote');
});

test('data of unknown age never overrides what the server holds', () => {
  assert.equal(mergeRemote({ hash: null, updatedAt: 0 }, 'h3', 'h2', 9), 'take-remote');
});

test('a remote version identical to the local one changes nothing', () => {
  assert.equal(mergeRemote({ hash: 'h2', updatedAt: 5, serverAt: 5 }, 'h2', 'h2', 9), 'same');
  assert.equal(mergeRemote({ hash: null, updatedAt: 7 }, 'h2', 'h2', 9), 'same');
});

test('a newer unsent edit with the same contents is kept, so its time reaches the server', () => {
  assert.equal(mergeRemote({ hash: null, updatedAt: 12 }, 'h2', 'h2', 9), 'keep-local');
  assert.equal(
    mergeRemote({ hash: 'h2', updatedAt: 12, serverAt: 5 }, 'h2', 'h2', 9),
    'keep-local',
  );
});
