# @hezaerd/sync

Last-write-wins sync between a device's TanStack DB collections and a Durable Object, over one
WebSocket. The collections stay the source of truth for the UI and work offline. The engine
remembers, for each row, which version the server holds, and exchanges whatever differs.

It came from Colibri, whose `verify-sync` skill and `verification/sync/Sync.tla` model-check it
with TLA+. Any change here is a change to that model: follow `apps/colibri/.claude/skills/verify-sync`.

| Import                   | Runs in        | What it has                                                          |
| ------------------------ | -------------- | -------------------------------------------------------------------- |
| `@hezaerd/sync/protocol` | app and Worker | the wire format: `SyncRow`, `ServerRow`, messages, their zod schemas |
| `@hezaerd/sync/rows`     | app and Worker | `RowMeta`, `hashRow`, `isDirty`, `mergeRemote`                       |
| `@hezaerd/sync/engine`   | app            | `startSync`                                                          |
| `@hezaerd/sync/status`   | app (React)    | `useSyncStatus`                                                      |

```ts
import { startSync } from '@hezaerd/sync/engine';

const sync = startSync({
  userId,
  collections: data,
  receiveOnly: ['members'], // the server writes these; devices only receive them
  database: `my-app-sync-${userId}`,
  socketUrl: () => new URL(`/api/sync?member=${userId}`, location.href),
  currentUser: async () => (await (await fetch('/api/auth/me')).json()).userId,
  sessionChanged: () => refreshAccount(),
});
// later
sync.stop();
```

The server half (storing rows, numbering them, answering `hello` and `push`) still lives in each
app's Durable Object.
