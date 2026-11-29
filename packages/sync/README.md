# @hezaerd/sync

Last-write-wins sync between a device's TanStack DB collections and a Cloudflare Durable Object,
over one WebSocket. The collections stay the source of truth for the UI and work offline. The
engine remembers, for each row, which version the server holds, and exchanges whatever differs.
The Durable Object keeps every row in one SQLite table and numbers each change, so a device that
reconnects asks only for what it missed.

The protocol is model-checked with TLA+: once every device is online and quiet, they all show
what the server holds, and the server holds the newest edit of each row. See
[Verification](#verification) before changing anything in `src`.

| Import                   | Runs in        | What it has                                                          |
| ------------------------ | -------------- | -------------------------------------------------------------------- |
| `@hezaerd/sync/engine`   | app            | `startSync`                                                          |
| `@hezaerd/sync/status`   | app (React)    | `useSyncStatus`                                                      |
| `@hezaerd/sync/server`   | Durable Object | `SyncServer`, the `rows` table                                       |
| `@hezaerd/sync/protocol` | app and Worker | the wire format: `SyncRow`, `ServerRow`, messages, their zod schemas |
| `@hezaerd/sync/rows`     | app and Worker | `RowMeta`, `hashRow`, `isDirty`, `mergeRemote`                       |

## Add sync to an app

A row is a collection name, a key, a plain JSON value and the time of its last edit. Two edits of
the same row: the later one wins, whole. Keep rows small, so that two people rarely edit the same
one at once.

### 1. The Durable Object

Put the `rows` table in the object's Drizzle schema, so `drizzle-kit generate` adds it to the
object's migrations:

```ts
// src/worker/roomSchema.ts
export { rows } from '@hezaerd/sync/server';
```

Hand the object's sockets to a `SyncServer`:

```ts
import { DurableObject } from 'cloudflare:workers';
import { SyncServer } from '@hezaerd/sync/server';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import { migrate } from 'drizzle-orm/durable-sqlite/migrator';

import migrations from '../../migrations/room/migrations.js';

export class Room extends DurableObject<Env> {
  private readonly sync: SyncServer;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const db = drizzle(ctx.storage);
    this.sync = new SyncServer(ctx, db, {
      refusalOf: (row, user) => (isWritable(row, user) ? null : 'not_allowed'),
      clean: (row) => (row.v === null ? row : { ...row, v: schemaOf(row.c).parse(row.v) }),
    });
    void ctx.blockConcurrencyWhile(() => migrate(db, migrations));
  }

  override fetch(request: Request): Response {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response(null, { status: 426 });
    const user = request.headers.get('X-User'); // set by the Worker after it checks the session
    if (!user) return new Response(null, { status: 400 });
    return this.sync.accept(user);
  }

  override webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): void {
    this.sync.message(socket, raw);
  }

  override webSocketClose(socket: WebSocket): void {
    this.sync.close(socket);
  }
}
```

The Worker authenticates, then forwards the upgrade with the user it found:

```ts
if (url.pathname === '/api/sync') {
  const forwarded = new Request(request);
  forwarded.headers.set('X-User', user.id);
  return env.ROOM.getByName(roomId).fetch(forwarded);
}
```

The server writes rows itself with `this.sync.commit(rows, null, null)`. Give each one a time
after the stored version's, such as `Math.max(Date.now(), (this.sync.stored(c, k)?.u ?? 0) + 1)`,
so it wins. `this.sync.stored(c, k)` and `this.sync.live(c)` read what it holds.

### 2. The app

```ts
import { startSync } from '@hezaerd/sync/engine';

const sync = startSync({
  userId,
  collections: data, // the user's TanStack DB collections, by collection name
  receiveOnly: ['members'], // the server writes these; devices only receive them
  database: `my-app-sync-${userId}`,
  socketUrl: () => new URL('/api/sync', location.href),
  currentUser: async () => (await (await fetch('/api/auth/me')).json()).userId,
  sessionChanged: () => refreshAccount(),
});
// when the user signs out
sync.stop();
```

`useSyncStatus()` gives the phase (`off`, `connecting`, `synced` or `offline`) and how many edits
the server has not confirmed yet. Only one sync runs per page.

### Hooks

All optional. They run inside the server's handling of one message, so they must stay synchronous
(no `await`), must not call `commit` again, and must not send on a socket. Use `ctx.waitUntil`
for anything slow.

| Hook                        | When                                      | Colibri uses it to                             |
| --------------------------- | ----------------------------------------- | ---------------------------------------------- |
| `refusalOf(row, user)`      | each row a device sends                   | refuse server-only collections and forged rows |
| `clean(row)`                | each allowed row, before it is stored     | drop fields its schemas do not know            |
| `write(user, rows, sender)` | each device push, in place of the default | send notifications about what changed          |
| `onStore(tx, { row, … })`   | each stored row, inside the transaction   | keep its own `grocery_edits` table in step     |
| `afterCommit(accepted)`     | each commit that stored rows              | plan its next reminder alarm                   |

A `write` hook must call `this.sync.screen(user, rows)` and then `this.sync.commit(allowed,
sender, user)` once, and return what they returned.

`clean` must give back what the device sent, once parsed: a default or a transform that changes
a row the device already parsed leaves that device with a version no one else has.

### What it does not do

- Merge fields: the later edit of a row replaces all of it.
- Forget deletes: a deleted row stays in `rows` with a null value, so devices that were away
  learn of it.
- Sync two accounts in one page, or guarantee anything about a reload in the middle of a push,
  or two tabs of one account. Both are outside the model.

## Verification

`verification/sync/Sync.tla` models the engine and `SyncServer`, with Colibri's server writes and Cozycal's assistant writes. The
[`verify-sync`](.claude/skills/verify-sync/SKILL.md) skill says which code each part of the model
stands for, and how to mirror a change into it. Then run:

```sh
bun run verify:sync    # every check; Java 11+, about 6 minutes on 16 cores
```

`bun test` covers the engine's row rules and the server's protocol without the model.
