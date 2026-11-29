---
name: verify-sync
description: "Model-check @hezaerd/sync, the device ↔ Durable Object sync protocol (last write wins, cursors, push/ack, catch-up on reconnect), with TLA+/TLC. Use before and after any change to packages/sync/src (engine.ts, rows.ts, protocol.ts, server.ts), to an app's sync hooks or server writes (Colibri: rowPolicy.ts, upsertMember, nudge, removeMember in src/worker/home.ts; Cozycal: the SyncServer hooks and callTool in src/worker/notebook.ts), and when someone asks whether sync can lose an edit or leave devices out of step."
---

# Verify sync

`@hezaerd/sync` promises two things. A change that breaks either one goes unnoticed in tests, because it shows up only in a rare order of messages.

- **Agreement.** Once every device is online and quiet, every device shows what the server holds. If this breaks, someone looks at different data than everyone else, in Colibri a different list of chores than the rest of the family, until that row is edited again.
- **Newest edit wins.** Once quiet, the server holds the newest edit of each row, by the time of the device that made it. If this breaks, an edit someone made later silently disappears.

`verification/sync/Sync.tla` models the engine and `SyncServer`, with Colibri's `Home` as the Durable Object whose own writes it includes, and Cozycal's `Notebook`, whose assistants edit the owner's rows. TLC tries every order of edits, pushes, acks, live updates, catch-ups, dropped sockets and reconnects within small bounds, and checks both rules in every reachable state.

## Does my change touch it?

The model covers this code. Paths starting with `packages/sync` are this package, at the root of the apps repository; the others are in `apps/colibri`, the app the model was written for, or in `apps/cozycal` where they say Cozycal. If your diff touches any of it, the check applies. It also applies if your diff changes what these functions read or write, even from elsewhere: the `rows` table (`server.ts`), the `SocketState` attachment, `RowMeta`, the sync cursor, or the record schemas in `src/shared/records.ts` and the write helpers in `src/app/data/household.ts` and `src/app/data/groceries.ts` (see "The server stores what was sent" below).

TLC reads `Sync.tla`, not the TypeScript. Running the check on a changed file without changing the model checks the old code. So first mirror your diff into `Sync.tla`: find the operators in the table below, and make them do what the code now does. A refactor you believe changes nothing is still mirrored, or checked line by line against its operator. Then run the check.

| Code                                                                                                                       | In the model                                                                 |
| -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `packages/sync/src/protocol.ts`: messages, `ServerRow`, `PUSH_BATCH`, `PULL_PAGE`                                          | message records in `DevicePushes`, `ServerHandlesHello`, `ServerHandlesPush` |
| `packages/sync/src/rows.ts`: `RowMeta`, `isDirty`, `mergeRemote`, `hashRow`                                                | `Meta`, `IsDirty`, `Merge`; a row's contents stand for its hash              |
| `packages/sync/src/engine.ts`: `clock`, `onLocalChanges`                                                                   | `DeviceEdits`                                                                |
| `engine.ts`: `applyRemote` (incl. the `applying` marker)                                                                   | `ApplyOne`, `ApplyRemote`                                                    |
| `engine.ts`: `push`                                                                                                        | `CanPush`, `PushMsg`, `AfterPush`, `DevicePushes`                            |
| `engine.ts`: `onMessage` (rows, ack, cursor skip)                                                                          | `OnRows`, `AckMeta`, `AckCursor`, `OnAck`, `DeviceReceives`                  |
| `engine.ts`: `connect` and its open/close handlers                                                                         | `DeviceConnects`, `DeviceLosesSocket`                                        |
| `src/app/account/session.ts`: the `receiveOnly` list it passes to `startSync` (collections whose `writer` is `'server'`)   | `ServerKeys`, and `DeviceKeys` for the rest                                  |
| `packages/sync/src/server.ts`: `accept`, `message` (hello), `sendSince`                                                    | `ServerHandlesHello`                                                         |
| `server.ts`: `message` (push), `acceptPush`, `write`, `screen`, `commit` (incl. `MAX_CLOCK_LEAD_MS`, the live update loop) | `ServerHandlesPush`, `Commit`, `CommitFrom`, `Broadcast`, `LiveTo`           |
| `server.ts`: `close`                                                                                                       | `ServerDropsSocket`                                                          |
| Colibri `src/worker/home.ts`: the `write` hook (`writeRows`: `screen`, then one `commit`)                                  | inside `ServerHandlesPush`                                                   |
| `home.ts`: `upsertMember`, `nudge` (their `sync.commit` call)                                                              | `ServerWrites`                                                               |
| `home.ts`: `removeMember` (its `sync.commit` of chores, its `sync.disconnect`)                                             | `ServerEditsRow`, `DeviceLosesSocket`                                        |
| Cozycal `src/app/account/session.ts`: the collections it passes to `startSync`, none of them `receiveOnly`                 | `DeviceKeys`                                                                 |
| Cozycal `src/worker/notebook.ts`: the `write` hook (`screen`, then one `commit` with `by` null)                            | inside `ServerHandlesPush`                                                   |
| `notebook.ts`: `callTool` (its `sync.commit(book.syncRows(), null, agent.id)`) and `ToolBook.syncRows`                     | `ServerEditsRow` with `AnyServerEdit`                                        |

Each operator in `Sync.tla` has a `code:` comment that names what it stands for.

Not covered, so a change only there does not need the check: `metaStore.ts` (persistence), `status.ts`, the engine's `socketUrl`, `currentUser` and `database` options, `disconnect` and `live`, push notifications and alarms, auth. Refusals (`refusalOf`, Colibri's `rowPolicy.ts`) are not modeled, but `clean` (Colibri's `cleaned()`) is, through the assumption below. The `onStore` and `afterCommit` hooks are not modeled either; the model is sound for them only while they keep the rules in "Assumptions" below.

**Sync commit: `4d5caa1`.** At that commit the model was confirmed to describe the code above. Colibri's own commits after it changed `src/worker/home.ts`, `src/shared/records.ts` (the chore schema), `src/worker/homeSchema.ts` and `src/app/data/household.ts` without a recorded check against the model: replay them against it before moving this commit. The move of the engine and server into this package was checked line by line and changes no operator. To see what changed since, run from the root of the apps repository:

```sh
git diff -M 4d5caa1 -- packages/sync apps/colibri/src/app/sync apps/colibri/src/shared/protocol.ts apps/colibri/verification apps/colibri/src/app/account/session.ts apps/colibri/src/worker/rowPolicy.ts apps/colibri/src/shared/records.ts apps/colibri/src/worker/home.ts apps/colibri/src/worker/homeSchema.ts apps/colibri/src/app/data/household.ts apps/colibri/src/app/data/groceries.ts
```

## Run it

From `packages/sync`:

```sh
bun run verify:sync                      # every check, about 6 minutes on 16 cores
bun run verify:sync agreement newest     # only the checks named
bun run verify:sync newest --trace       # also print TLC's full output
bun run verify:sync --explain FILE       # print a saved TLC output as steps
```

The command needs Node and the network on its first run. It uses Java 11 or later from `JAVA`, then `java` on PATH, then downloads a pinned Temurin JRE. It downloads `tla2tools.jar` 1.7.4 and checks its SHA-256. Both go in `node_modules/.cache/sync-tla`. Set `TLA2TOOLS` to use your own jar. A check that runs longer than 5 minutes is reported as `timeout`.

Each check in `verification/sync/checks.json` says what TLC must report: `pass`, or the one rule it must find broken. The command prints `ok` when TLC reports that, and `FAIL` with the trace when it does not. It exits non-zero on any `FAIL`.

| Check                              | Config            | Expect                        | What it shows                                                                      |
| ---------------------------------- | ----------------- | ----------------------------- | ---------------------------------------------------------------------------------- |
| `agreement`                        | `Agreement.cfg`   | pass                          | Devices start offline, connect, edit with reverts, and reconnect, and still agree. |
| `newest`                           | `Newest.cfg`      | pass                          | Newest edit wins with one clock 1 ahead, when each edit writes new contents.       |
| `catch-up`                         | `CatchUp.cfg`     | pass                          | Server writes that race a device's hello are not skipped.                          |
| `clamp`                            | `Clamp.cfg`       | pass                          | Devices agree when the server clamps a fast clock's times.                         |
| `chart`                            | `Chart.cfg`       | pass                          | A model small enough for a statechart of the whole graph.                          |
| `vacuity`                          | `Vacuity.cfg`     | breaks `NeverQuietAfterEdits` | Quiet states after edits exist, so the rules are not vacuous.                      |
| `same-content`                     | `SameContent.cfg` | pass                          | Newest edit wins with reverts, repeated contents and a server edit. See below.     |
| `assistant`                        | `Assistant.cfg`   | pass                          | The same with a Cozycal assistant's edit, which may create or delete the row.      |
| `mutant-*`                         | as listed         | breaks the rule named         | The rule fails when the code it guards is broken.                                  |
| `mutant-ack-skips-unconditionally` | `CatchUp.cfg`     | pass                          | The ack's `cursor === range.from - 1` test never decides anything in the model.    |

Bounds: 2 devices, 1 row that devices write, 2 or 3 contents plus deleted, up to 3 local edits, 3 sockets opened in all (so at most one reconnect), and real time 0 to 1 (a device's own edits still get increasing times from `clock()`). `catch-up` adds 1 server-only row with 2 server writes and allows 1 local edit. `same-content` adds 1 server edit of the shared row (`removeMember`). `assistant` adds 1 server edit that may also create, delete or rewrite the row (Cozycal's `callTool`, `AnyServerEdit = TRUE`), with 1 content plus deleted, so it stays near a minute; with 2 contents it outgrows the 5 minute limit on 4 cores. `newest` writes fresh contents only, because repeated contents with a skewed clock run for over 10 minutes; `same-content` covers repeated contents with clocks that agree. `Newest.cfg`, `SameContent.cfg`, `Clamp.cfg` and `Chart.cfg` start both devices online. `Newest.cfg` runs one clock 1 ahead, within `Lead`. `Clamp.cfg` runs one clock 2 ahead with `Lead = 0`. The other configs run with clocks that agree, and only those use `SYMMETRY DeviceSymmetry`. Symmetry is sound there because devices differ only by name, and socket ids are opaque. Never add it to a config where `AheadBy` is not 0.

## Read a result

Read every result with the hstack **statechart** skill (`/hstack:statechart`). Run it on `verification/sync/Sync.tla` with the config of the check, and give it `verification/sync/view.mjs` as its view, which labels each state with what each device shows and what the server holds. For a broken rule it gives the shortest path to the break in plain words. The checking configs have millions of states, far over its chart budget, so for them it draws only the bug paths. For a chart of how sync moves when nothing goes wrong, run it on `Chart.cfg`.

The command itself prints a broken rule's trace as numbered steps: the TLA+ action, then only the variables that changed. The actions map to code through the table above. `dev[d].local` is what the device shows, `dev[d].meta` is its `RowMeta`, `srv` is the `rows` table, `c2s` and `s2c` are the socket queues.

### A real bug or a modeling error?

Replay the trace against the code, one step for each action. Point at the line of code that does each step.

- If some step cannot happen in the code, the model is wrong. Fix `Sync.tla`. Do not touch the rule.
- If every step can happen, it is a bug in the code. Report it with the trace told in the code's words, and the harm in one sentence. Do not weaken the rule or shrink the bounds to make it pass.
- `error` or `timeout` is neither. Read the TLC output (`--trace`). Usually a spec edit failed to parse or the state space grew.

## Fixed: an edit back to the server's contents keeps its time

Before `4d5caa1`, sync compared contents, not edits. An edit back to the contents the server already held got no time of its own, and was never sent. TLC's shortest trace: Alice renames a chore A, then B, then back to A, and Alice's connection drops before B's ack arrives. The server still stores B, and every device, theirs too, ends on B. With two members, an older edit that reached the server later beat such an edit. Moving a grocery to the cart and back is the same pattern.

The fix gives `RowMeta` a `serverAt`, the time of the version the server holds. A row is dirty when its contents differ from the server's or its time is newer (`isDirty`). `onLocalChanges` stamps every change, and recognizes the echo of `applyRemote`'s own write by the `applying` marker, not by its hash. `mergeRemote` keeps a newer unsent edit even when its contents match. The ack records the hash and the time it sent. Meta saved before `serverAt` existed reads it as `updatedAt`, which keeps the old behaviour for those rows until they change.

`same-content` checks the fix. `mutant-edit-back-unstamped` and `mutant-same-before-keep-local` put back the two halves of the old behaviour, and each must break `NewestEditWins`.

## When a change is intended

When you change the covered code on purpose:

1. Update `Sync.tla` so that it describes the new code. Keep one synchronous handler as one action, and keep each `code:` comment true. Do not shape the change by what makes TLC pass. If you add an action, add its label to `view.mjs`.
2. If a mutant's `find` text no longer appears in `Sync.tla`, the command stops and names it. Update that mutant's `find` and `replace` to break the same guard in the new spec. Each mutant must still break its rule.
3. Change a rule only if the promise changed on purpose. Cite the evidence: the doc comment, test or commit that says so.
4. Run `bun run verify:sync`. Every check must print `ok`.
5. Then move the sync commit above to the commit you checked, and update the coverage table. Move it only after you have confirmed that the model describes the code at that commit.

For upkeep after changes that skipped this skill, use `/hstack:maintain-formal-verification-skill`.

## Assumptions and what is left out

- **One step per handler.** The server handles each socket message and each server write in one synchronous call. `SyncServer`'s hooks run inside that call: `write`, `onStore` and `afterCommit` must not `await`, and must not call `commit` again or send on a socket. Colibri's keep this: `writeRows` screens and commits once, `onStore` writes only its own `grocery_edits` table, and `afterCommit` only schedules an alarm with `waitUntil`. So do Cozycal's: its `write` screens and commits once, and its `afterCommit` only plans an alarm with `waitUntil`. `callTool` runs the tool and its one `commit` in one call with no `await`. A hook that breaks it needs its own model actions. Device handlers are synchronous too. TanStack DB delivers the change event of `insert`/`update`/`delete` synchronously (see `emitEvents` with `forceEmit` in `@tanstack/db` `collection/changes.js`), so `applyRemote` and the `onLocalChanges` echo are one step. The `applying` marker depends on it: it is set only while `applyRemote` writes. If a change adds an `await` to any of these, split the action, and find another way to tell the echo from an edit.
- **Sockets** are FIFO while open. When a device sees its socket close, the server may still read what was sent before, and whatever it sends next is lost.
- **Catch-up** is one page. `PULL_PAGE` paging and `PUSH_BATCH` limits are not modeled; neither bound is reached with 2 rows.
- **No restarts.** The model keeps each device's memory forever. A reload or a killed app, where `MetaStore` (flushed after 50 ms), the cursor and the TanStack rows persist in separate IndexedDB transactions, is not covered. Neither are two tabs of one account, which share storage but run separate engines. Another tab's write reaches this tab's `onLocalChanges` as a change, and is stamped and pushed as an edit of this tab.
- **Honest devices.** Refusals are not modeled: `refusalOf` (Colibri's `rowPolicy.ts`) and the `refusedReply` it triggers.
- **The server stores what was sent.** `screen` stores `clean(row)`, in Colibri `cleaned(row)`, the row after `schema.parse`, while the sender records the hash of what it sent and never gets its own row back. The model assumes the two are equal. Every app that passes a `clean` hook must keep this. In Colibri they are equal at the sync commit, because every device write goes through its schema first (`saveChore`, `assign`, `toggleDone` in `household.ts`, `saveGrocery`, `saveClaim` in `groceries.ts`, and `ChoreEditor` builds through `choreSchema.safeParse`), and the schemas give back what they are given once parsed. If a schema gains a default or a transform that changes a parsed row again, or a write skips the parse, the sender keeps a version that no other device has. That breaks Agreement outside the model.
- **Safety only.** The check does not show that sync ever finishes, only that it is right when it does. A change that leaves a push stuck forever passes.
- **`NewestEditWins` is checked only with clocks within `Lead`.** `clamp` checks agreement with a fast clock, not which edit wins. What the clamp in `commit` is for, that a fast clock cannot win against every later edit, is not checked, and no mutant removes it.
- Pass means: no counterexample within these bounds.
