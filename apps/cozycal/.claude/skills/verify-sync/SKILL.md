---
name: verify-sync
description: "Check a change to Cozycal's device sync against its TLA+ model: the sync engine (src/app/sync/engine.ts, rows.ts), the wire format (src/shared/protocol.ts) and the sync half of the Notebook Durable Object (src/worker/notebook.ts). Use when a change touches those files, when their devices show different data, or before changing how devices and the Notebook exchange rows."
---

# Verify sync

The roadmap promise is that they can "trust that both devices show the same thing". A TLA+ model of the sync protocol, `verification/sync/Sync.tla`, checks that promise with the TLC model checker. TLC tries every order of steps: two devices, the Notebook, edits, assistant writes, pushes, acks, live updates, catch-ups and lost connections. A test checks only the orders someone wrote down.

## What is checked

| Rule               | In plain words                                                                                                                                                     | The harm when it breaks                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `NoLostEdit`       | Their newest edit of a row, or one an assistant made for them, is always either in the Notebook or still waiting to be sent on the device where they made it.          | Something they wrote disappears from every device.                                  |
| `DirtyMatchesMeta` | The engine's `dirty` set always equals what `reconcile()` would rebuild from `meta` and their collections.                                                           | After an app restart, a change is never sent, or is sent again in the wrong state. |
| `Converged`        | Once sync is quiet (both devices online, nothing to send, nothing on the wire), both devices show every row as the Notebook holds it, and that is their newest edit. | Their iPad and iPhone show different plans, and nothing ever fixes it.               |

Each config file in `verification/sync/` is one TLC run:

| Config                   | Rules                            | Bounds                                         |
| ------------------------ | -------------------------------- | ---------------------------------------------- |
| `NoLostEdit.cfg`         | `NoLostEdit`, `DirtyMatchesMeta` | 2 devices, 2 rows, 3 edits, 2 lost connections |
| `ConvergedOnline.cfg`    | `Converged`                      | the same, with no lost connections             |
| `ConvergedReconnect.cfg` | `Converged`                      | the same, with 2 lost connections              |

## Does my change touch it?

The model describes the code at the sync commit. Covered code:

| Code                                                                              | Model action or operator                                              |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `src/app/sync/rows.ts` `isDirty`, `mergeRemote`                                   | `IsDirty`, `Merge`                                                    |
| `src/app/sync/engine.ts` `onLocalChanges`, `clock`                                | `YouEdit`                                                             |
| `src/app/sync/engine.ts` `push`                                                   | `DevicePushes`                                                        |
| `src/app/sync/engine.ts` `onMessage` ('rows' branch), `applyRemote`               | `DeviceGetsRows`, `ApplyRemote`                                       |
| `src/app/sync/engine.ts` `onMessage` ('ack' branch)                               | `DeviceGetsAck`                                                       |
| `src/app/sync/engine.ts` `connect` (the 'open' and 'close' listeners)             | `DeviceConnects`, `ConnectionDrops`                                   |
| `src/app/sync/engine.ts` `reconcile`, `track`                                     | `DirtyMatchesMeta` (a restart acts like a reconnect while this holds) |
| `src/worker/notebook.ts` `fetch`, `webSocketClose`                                | `DeviceConnects`, `ConnectionDrops`, how messages are routed          |
| `src/worker/notebook.ts` `webSocketMessage` (hello), `sendSince`, `SocketState`   | `ServerHandlesHello`, the `caughtUp` variable                         |
| `src/worker/notebook.ts` `acceptPush`, `commit` (called with a sender socket)     | `ServerHandlesPush`                                                   |
| `src/worker/notebook.ts` `callTool`, `ToolBook.syncRows`, `commit(rows, null)`    | `AssistantWrites`                                                     |
| `src/shared/protocol.ts` `ClientMessage`, `ServerMessage`, `SyncRow`, `ServerRow` | the message records in every action                                   |

Sync commit: `a26a7d7cc9e43d352d948bcd26cd22d50a20a132`. To see what changed in covered code since then:

```sh
git diff a26a7d7cc9e43d352d948bcd26cd22d50a20a132 -- src/app/sync/engine.ts src/app/sync/rows.ts src/shared/protocol.ts src/worker/notebook.ts
```

A change counts when it alters what one of the functions above does to sync state or messages. Changes to reminders, `calendar`, `ping` and the `REMINDING` alarm in `notebook.ts`, to `metaStore.ts`, or to `status.ts` do not count. Neither do `hashRow` and `plainRow`, which the model takes to be a perfect fingerprint.

## Run

```sh
bun run verify:sync
```

It needs Java 11 or later. It uses `JAVA` when set; otherwise it tries `java` on the PATH, then `JAVA_HOME`, then the JDKs that IntelliJ and Gradle download into `~/.jdks` and `~/.gradle/jdks`, newest first. Look there before you install a Java. On the first run it downloads TLC 1.7.4 (checksum-checked) into `node_modules/.cache/tla2tools/`. Set `TLA2TOOLS` to use a `tla2tools.jar` you already have. A run takes about 70 seconds; `NoLostEdit.cfg` and `ConvergedReconnect.cfg` take most of that, at about 1.2 million states each. `run.ts` runs TLC with its off-heap fingerprint set (`OffHeapDiskFPSet`). With TLC 1.7.4's default set, about one run in two ends with "Division by zero" after it has checked every state, while it estimates the odds of a fingerprint collision; that is a TLC bug, not a model error.

`verification/sync/run.ts` runs the three configs, then the mutants. Each mutant is a copy of `Sync.tla` with one known break in it, and the check it targets must catch it. The output lines mean:

- `PASS`: the rule holds in every state within the bounds.
- `KNOWN FINDING`: the check fails on the rule recorded as a finding in `run.ts` (see below), as expected. The line gives the path of TLC actions and the trace file.
- `CAUGHT`: a mutant broke its check, as it must.
- `SKIP`: a mutant targets a check that already fails on a known finding, so it proves nothing yet.
- `FAIL`: a rule broke that should hold, a known finding no longer reproduces, a mutant was not caught, a mutant's text is no longer in `Sync.tla`, or TLC stopped on an error. The command then exits 1.

Read every TLC result with the hstack **statechart** skill (`/hstack:statechart`), on `Sync.tla` and the config that failed. For each broken rule, it gives the shortest path in plain words. When the check passes, it draws a chart of how sync moves between states. The model has more states than the chart budget, so expect a chart of the bug paths only.

## A real bug or a modeling error?

Replay the trace against the code, one action at a time, using the coverage table. For each step, open the function and confirm that the code really does what the action did, from the state the trace shows.

- If every step matches the code, it is a real bug. Report it in the code's words: who does what on which device, and what they sees in the end. Do not weaken the rule, shrink the bounds, or add a guard to the model that the code does not have. Do not change product code unless the user asks. For more certainty, replay it against the real Notebook, the way `verification/sync/replay-cursor-jump.mjs` does.
- If a step does something the code cannot do, the model is wrong. Fix that action to match the code and run again. One action must stay one handler run to the end. JavaScript and a Durable Object each finish a handler before they start the next, and nothing finer is modeled.

## Update the model for an intended change

1. Change the matching action in `Sync.tla` so that it does what the new code does. Keep the comment that names the function. Add a variable when the code adds state that changes what is sent or stored.
2. If a mutant's `find` text in `run.ts` no longer appears in `Sync.tla`, rewrite the mutant to make the same break in the new text. Never delete a mutant just to pass.
3. Add a mutant for each new guard: remove the guard, and name the code it mirrors.
4. Run `bun run verify:sync`. It must end `verify:sync OK`.
5. Replay the scratch break below, or one that fits your change, to see that the check still catches a real bug.
6. Move the sync commit above to the new commit, but only after you confirm that every row of the coverage table describes the code at that commit.

## Fixed: a device could skip rows forever after a reconnect

The first model of this code failed `ConvergedReconnect.cfg` on `Converged`. In the code's words:

1. They adds task A on the iPad; `acceptPush` stores it at seq 1.
2. The iPhone, last synced before A, opens its socket and sends `hello` with cursor 0.
3. Before that hello is answered, they adds task B on the iPad. `acceptPush` stored it at seq 2 and forwarded `rows [B], cursor 2` to every socket in `ctx.getWebSockets()`, the iPhone's among them.
4. The iPhone's `onMessage` applied B and saved cursor 2.
5. The iPhone lost the connection before the answer to its hello arrived, reconnected with cursor 2, and never received task A.

The fix: `webSocketMessage` marks a socket `caughtUp` (a `SocketState` attachment, which survives hibernation) once `sendSince` has answered its hello, and `acceptPush` forwards live rows only to sockets that are `caughtUp`. The mutant "live updates before the catch-up" puts the old behavior back and must stay `CAUGHT`.

`node verification/sync/replay-cursor-jump.mjs` replays the old path against the real Notebook. Run `bun run db:migrate:local`, then start `bun dev`, then run the script with the dev server's sync URL, such as `ws://localhost:5173/api/sync`. The script signs a throwaway user straight into the local D1 file. It prints `NOT REPRODUCED` with the fix, and `REPRODUCED` with exit code 1 if the bug comes back.

With the fix, the guard `cursor === message.range.from - 1` in `onMessage`'s 'ack' branch always holds when an ack arrives: TLC checked that over all 1.2 million states of `ConvergedReconnect.cfg`. Removing the guard changes nothing the model can see, so it has no mutant. The guard stays in the code as a safety net.

## Scratch break to test this skill

To see the check catch a real bug, drop the refusal in `acceptPush` (`src/worker/notebook.ts`): change `if (stored && stored.u > row.u)` to `if (false)`. In `ServerHandlesPush` in `Sync.tla`, make the same change: `refused  == {r \in msg.rows : FALSE}`. Then `bun run verify:sync` fails on `NoLostEdit.cfg`, with `NoLostEdit` broken: two devices push, and the older edit replaces their newer one in the Notebook. The mutant "server keeps an older row" also reports that its text is gone, because it makes the same change. Undo both changes, and the run is back to `verify:sync OK`.

The model is written by hand from the code, so TLC checks only what `Sync.tla` says. A change to covered code that is not carried into `Sync.tla` still passes. Changing the code alone proves nothing; always make the matching model change.

## Scope and assumptions

- The bounds are 2 devices, 2 rows, 3 edits and 2 lost connections. Assistant writes count against the same 3 edits. A pass covers every order of steps within them, not beyond them.
- An assistant write gets `u = max(now, storedU + 1)`. With the model's agreed clocks, `now` is always the larger, so TLC never takes the `storedU + 1` branch. That branch matters only when a device clock runs ahead of the server's; `bun run smoke` checks it against the real Notebook.
- Device clocks agree, and every edit gets a later time than the edit before it. With real clock skew, last-write-wins picks the edit with the later device clock, which may not be their latest edit. That is the design, and it is not checked.
- A WebSocket delivers in order and loses only what is in flight when it closes. A lost connection is modeled from the device side; the Notebook's view of a dead socket is folded into the same step.
- One catch-up page: `PULL_PAGE` (500) and `PUSH_BATCH` (200) are never reached.
- `hashRow` never collides, and `$`-prefixed fields are ignored, as `plainRow` does.
- Not modeled: what a tool decides (assistant.ts), only that it writes one row; `metaStore.ts`'s 50 ms delayed write and an app crash between writes; sign-out and account switch (`stopSync`, `MetaStore.reset`); rows that were already on the device before sign-in (`reconcile` giving `updatedAt: 0`); reminders and the alarm; images in R2. An app restart is covered as a reconnect, because `DirtyMatchesMeta` holds.
- Dormant metadata from a removed collection is modeled as `DormantKey` with a real hash and no local row. `DirtyMatchesMeta` checks that `reconcile` ignores it. Dormant server rows are otherwise outside the model.
- Liveness ("sync eventually becomes quiet") is not checked. `Converged` speaks only about quiet states.
