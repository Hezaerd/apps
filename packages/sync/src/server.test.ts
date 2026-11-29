import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { drizzle } from 'drizzle-orm/durable-sqlite';

import { PULL_PAGE } from './protocol.ts';
import type { ServerMessage, ServerRow, SyncRow } from './protocol.ts';
import { MAX_CLOCK_LEAD_MS, SyncServer } from './server.ts';
import type { SocketState, SyncServerOptions } from './server.ts';

/** A Durable Object's SQLite storage and sockets, in memory. */
function harness(options: SyncServerOptions = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(
    'CREATE TABLE `rows` (`c` text NOT NULL, `k` text NOT NULL, `v` text, `u` integer NOT NULL, `s` integer NOT NULL, `by` text, PRIMARY KEY(`c`, `k`));' +
      'CREATE UNIQUE INDEX `rows_by_seq` ON `rows` (`s`);',
  );
  const sockets: FakeSocket[] = [];
  const ctx = {
    storage: {
      sql: {
        exec(query: string, ...params: (string | number | null)[]) {
          const values = sqlite.prepare(query).all(...params);
          const arrays = values.map((value) => Object.values(value));
          return { toArray: () => values, raw: () => ({ toArray: () => arrays }) };
        },
      },
      transactionSync: <T>(run: () => T): T => run(),
    },
    getWebSockets: () => sockets,
  } as unknown as DurableObjectState;
  const server = new SyncServer(ctx, drizzle(ctx.storage), options);

  function socket(user: string, caughtUp = true): FakeSocket {
    let state: SocketState = { caughtUp, user };
    const fake: FakeSocket = {
      sent: [],
      closed: null,
      send: (message: string) => fake.sent.push(JSON.parse(message) as ServerMessage),
      close: (code?: number, reason?: string) => {
        fake.closed = { code, reason };
      },
      serializeAttachment: (value: unknown) => {
        state = value as SocketState;
      },
      deserializeAttachment: () => state,
    };
    sockets.push(fake);
    return fake;
  }

  const ws = (fake: FakeSocket) => fake as unknown as WebSocket;
  return {
    server,
    socket,
    hello: (fake: FakeSocket, cursor: number) =>
      server.message(ws(fake), JSON.stringify({ t: 'hello', cursor })),
    push: (fake: FakeSocket, id: number, rows: SyncRow[]) =>
      server.message(ws(fake), JSON.stringify({ t: 'push', id, rows })),
    write: (rows: SyncRow[]) => server.commit(rows, null, null),
  };
}

interface FakeSocket {
  sent: ServerMessage[];
  closed: { code: number | undefined; reason: string | undefined } | null;
  send(message: string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

const row = (k: string, u: number, v: Record<string, unknown> | null = { id: k }): SyncRow => ({
  c: 'items',
  k,
  v,
  u,
});

test('a hello gets every row after its cursor, in pages, and then live updates', () => {
  const h = harness();
  h.write(Array.from({ length: PULL_PAGE + 2 }, (_, i) => row(`r${i}`, 1)));
  const late = h.socket('ana', false);
  h.write([row('before-hello', 1)]);
  assert.deepEqual(late.sent, [], 'no live update before the hello');

  h.hello(late, 1);
  const pages = late.sent as Extract<ServerMessage, { t: 'rows' }>[];
  assert.deepEqual(
    pages.map((page) => [page.rows.length, page.cursor, page.more]),
    [
      [PULL_PAGE, PULL_PAGE + 1, true],
      [2, PULL_PAGE + 3, false],
    ],
  );
  assert.equal(pages[0]?.rows[0]?.s, 2, 'rows at or below the cursor are not sent again');

  h.write([row('after-hello', 1)]);
  assert.deepEqual(late.sent.at(-1), {
    t: 'rows',
    rows: [{ c: 'items', k: 'after-hello', v: { id: 'after-hello' }, u: 1, s: PULL_PAGE + 4 }],
    cursor: PULL_PAGE + 4,
    more: false,
  });
});

test('a push is acked with its seq range and goes live to every other caught-up socket', () => {
  const h = harness();
  const sender = h.socket('ana');
  const other = h.socket('ben');
  const offline = h.socket('cam', false);
  h.push(sender, 7, [row('a', 10), row('b', 10)]);

  assert.deepEqual(sender.sent, [{ t: 'ack', id: 7, range: { from: 1, to: 2 }, newer: [] }]);
  assert.deepEqual(other.sent, [
    {
      t: 'rows',
      rows: [
        { c: 'items', k: 'a', v: { id: 'a' }, u: 10, s: 1 },
        { c: 'items', k: 'b', v: { id: 'b' }, u: 10, s: 2 },
      ],
      cursor: 2,
      more: false,
    },
  ]);
  assert.deepEqual(offline.sent, []);
});

test('an older edit loses: the ack sends the newer version back and stores nothing', () => {
  const h = harness();
  h.write([row('a', 20, { id: 'a', name: 'newer' })]);
  const sender = h.socket('ana');
  h.push(sender, 1, [row('a', 10, { id: 'a', name: 'older' })]);

  assert.deepEqual(sender.sent, [
    {
      t: 'ack',
      id: 1,
      range: null,
      newer: [{ c: 'items', k: 'a', v: { id: 'a', name: 'newer' }, u: 20, s: 1 }],
    },
  ]);
  assert.equal(h.server.stored('items', 'a')?.v?.name, 'newer');
});

test('a device clock far ahead is held back; the server’s own writes are not', (t) => {
  const now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const h = harness();
  h.push(h.socket('ana'), 1, [row('fast', now + MAX_CLOCK_LEAD_MS * 10)]);
  assert.equal(h.server.stored('items', 'fast')?.u, now + MAX_CLOCK_LEAD_MS);

  h.write([row('server', now + MAX_CLOCK_LEAD_MS * 10)]);
  assert.equal(h.server.stored('items', 'server')?.u, now + MAX_CLOCK_LEAD_MS * 10);
});

test('a refused row is answered with the server’s version, at least as new, and an allowed one is cleaned', (t) => {
  t.mock.method(console, 'warn', () => {});
  const h = harness({
    refusalOf: (pushed, user) => (pushed.k === 'locked' && user !== 'owner' ? 'not_yours' : null),
    clean: (pushed) => ({ ...pushed, v: pushed.v && { id: pushed.v.id } }),
  });
  h.write([row('locked', 5, { id: 'locked', name: 'kept' })]);
  const sender = h.socket('ana');
  h.push(sender, 1, [
    row('locked', 50, { id: 'locked', name: 'taken' }),
    row('free', 50, { id: 'free', junk: 1 }),
  ]);

  const ack = sender.sent[0] as Extract<ServerMessage, { t: 'ack' }>;
  assert.deepEqual(ack.newer, [
    { c: 'items', k: 'locked', v: { id: 'locked', name: 'kept' }, u: 50, s: 1 },
  ]);
  assert.deepEqual(ack.range, { from: 2, to: 2 });
  assert.equal(h.server.stored('items', 'locked')?.v?.name, 'kept');
  assert.deepEqual(h.server.stored('items', 'free')?.v, { id: 'free' });
  assert.equal(h.server.screen('owner', [row('locked', 60)]).refused.length, 0);
});

test('hooks see each stored row inside the commit, and every commit that stored rows', () => {
  const stores: { k: string; before: unknown; by: string | null }[] = [];
  const commits: ServerRow[][] = [];
  const h = harness({
    onStore: (_tx, { row: stored, stored: before, by }) =>
      stores.push({ k: stored.k, before: before?.v ?? null, by }),
    afterCommit: (accepted) => commits.push(accepted),
  });
  h.write([row('a', 1, { id: 'a', n: 1 })]);
  h.push(h.socket('ana'), 1, [row('a', 2, { id: 'a', n: 2 }), row('b', 2)]);
  h.push(h.socket('ben'), 1, [row('a', 1)]);

  assert.deepEqual(stores, [
    { k: 'a', before: null, by: null },
    { k: 'a', before: { id: 'a', n: 1 }, by: 'ana' },
    { k: 'b', before: null, by: 'ana' },
  ]);
  assert.deepEqual(
    commits.map((accepted) => accepted.map(({ k, s }) => `${k}@${s}`)),
    [['a@1'], ['a@2', 'b@3']],
    'a commit that stored nothing runs no hook',
  );
});

test('a custom write hook replaces how pushes are stored', () => {
  const seen: string[] = [];
  let server: SyncServer | undefined;
  const h = harness({
    write: (user, incoming, sender) => {
      seen.push(user);
      const { allowed, refused } = server!.screen(user, incoming);
      return { ...server!.commit(allowed, sender, user), refused };
    },
  });
  server = h.server;
  const sender = h.socket('ana');
  h.push(sender, 3, [row('a', 1)]);
  assert.deepEqual(seen, ['ana']);
  assert.deepEqual(sender.sent, [{ t: 'ack', id: 3, range: { from: 1, to: 1 }, newer: [] }]);
});

test('a malformed message closes its socket; disconnect closes only that user’s sockets', () => {
  const h = harness();
  const broken = h.socket('ana');
  h.server.message(broken as unknown as WebSocket, '{"t":"push","rows":"nope"}');
  assert.deepEqual(broken.closed, { code: 1003, reason: 'Invalid message' });

  const ben = h.socket('ben');
  const ana = h.socket('ana');
  h.server.disconnect('ana', 1008, 'Removed');
  assert.deepEqual(ana.closed, { code: 1008, reason: 'Removed' });
  assert.equal(ben.closed, null);
});

test('live() lists the rows that are not deleted', () => {
  const h = harness();
  h.write([row('a', 1), row('b', 1, null)]);
  assert.deepEqual(
    h.server.live('items').map(({ k }) => k),
    ['a'],
  );
});
