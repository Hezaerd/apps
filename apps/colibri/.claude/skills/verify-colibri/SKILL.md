---
name: verify-colibri
description: Launch an isolated Colibri instance (Vite + Cloudflare Worker + D1 + Durable Object, seeded with a three-member household) and drive the installable web app in a T3 Code preview tab to prove a chore-planner feature works, with screenshots and a server-side read of the synced rows. Use when asked to verify, demo, screenshot, or prove a Colibri UI change (Aujourd'hui, Corvées, Relancer, Réglages), not for unit tests.
---

# Verify Colibri

Colibri is a French-language chore planner PWA where each household gets its own synced space. The user touches a phone-sized web UI with two tabs, `Aujourd'hui` (`/`) and `Corvées` (`/corvees`), plus `Réglages` (`/reglages`). Data lives in IndexedDB on the device and syncs over a WebSocket (`/api/sync`) to a Durable Object. The Worker also serves `/api/auth/*` (passkeys), `/api/household*` (name, invitation, owner controls), `/api/push/*` and `/api/nudge`.

Every command runs from the repo root. `H` below stands for:

```sh
node .claude/skills/verify-colibri/scripts/colibri-verify.mjs
```

Feature recipes live in [features/README.md](features/README.md). Read the index, then the one feature file you need.

## Launch

1. Install dependencies once per checkout: `pnpm install --frozen-lockfile`.
2. Start a run: `H up` (default port `5190`; `H up --port 5191` for another). It:
   - creates `.cloudflare/verify/<run-id>/` with its own `.dev.vars` (fresh VAPID keys) and an empty `state/`,
   - applies `migrations/d1` with `cf d1 migrations apply ... --local --persist-to <run>/state`,
   - starts `node node_modules/vite/bin/vite.js --config .claude/skills/verify-colibri/scripts/vite.verify.config.ts --port <port> --strictPort` detached, logging to `<run>/dev.log`,
   - runs `scripts/seed.mts <url>` against that URL only, and records the three members' ids and session cookies in `<run>/run.json`.
3. Ready is the line `ready http://localhost:5190 run=<id> pid=<pid>`. `up` prints it only after a seeded session resolves through D1 (`/api/auth/me` returns Léo's id) and `/api/push/key` returns this run's VAPID key. Any other ending is a failure, and the message names the log to read.

Why not `pnpm dev`: `cf dev` uses the checkout's `.cloudflare/state` and `.dev.vars` and cannot take a port. The wrapper config loads `vite.config.ts` unchanged and swaps only the Cloudflare plugin for one with `persistState` and `envDir` in the run dir. It throws if it finds no Cloudflare plugin to swap, so it never silently falls back to shared state. The checkout's `.cloudflare/state` and `.dev.vars` are never read or written.

Isolation: two runs can coexist on different ports in different checkouts. One checkout records one current run (`.cloudflare/verify/current.json`), so `H up` refuses while that run is alive. Never drive the user's own `pnpm dev` on `5173`.

## Doctor

`H doctor` is read-only. It prints JSON and exits 1 unless all of these hold:

- `processAlive`: the recorded pid exists.
- `ourInstance`: `/api/push/key`, read with the seeded cookie, returns this run's VAPID key, so the port belongs to this run.
- `sessionValid`: Léo's cookie resolves to Léo's id.
- `stateDir`: `<run>/state/v3` exists.

It also reports `head` against `startedAtHead`. Vite hot-reloads app code, but a changed `src/worker` file or new migration needs `H down` and `H up`. Run doctor first whenever anything looks off. If it fails, run `H down`, then `H up`. Don't patch a half-alive instance.

## Drive

The harness is T3 Code's preview tools against `http://localhost:<port>`.

1. Open a tab of your own in the **incognito** profile, so the seeded cookie never lands in the user's default profile:
   `preview_open` with `target: {kind: "environment-port", port: 5190, path: "/"}`, `profileId: "incognito"`, `reuseExistingTab: false`, `open: false`. Keep the returned `tabId` and pass it to every later call.
2. Use a phone viewport, which is what the app is designed for: `preview_resize` `{mode: "freeform", width: 390, height: 844}`.
3. Sign in as a seeded member. Run `H login leo` (or `laura`, `jules`). It prints one JS expression. Pass it verbatim to `preview_evaluate`, and require `ok: true` in the result. Then `preview_navigate` to the same target so the app boots signed in. This injects the session cookie. That is harness setup, not proof of sign-in (see [features/account.md](features/account.md)).
4. Take one `preview_snapshot` after each `preview_navigate` before the first `preview_act`. In practice, a click sent straight after navigate plus resize can time out with "still matches an element" and never land. If a click times out that way, snapshot, check the page didn't change, and retry once. Act with `preview_act`, using the CSS or Playwright selectors from the feature file. They rely on ARIA labels and visible French text (`[role="checkbox"][aria-label="Vaisselle"]`, `button[aria-label="Relancer Laura"]`, `nav[aria-label="Navigation principale"] a[href="/corvees"]`). Wait with `preview_wait_for` on visible text, such as `text: "2 sur 2"`, never a fixed sleep.
5. Read state with `preview_snapshot` (accessibility tree and visible text) or a read-only `preview_evaluate` (for example the toast: `document.querySelector('output.toast')?.textContent`).
6. Read the server's copy with `H rows <collection> [key] [--match text]`. It opens a sync socket as Léo and prints the live rows (`chores`, `completions`, `overrides`, `nudges`, `members`). A deleted row shows `"v": null`. This is the side-effect check: the UI updates optimistically from IndexedDB, so only `rows` proves the change reached the Durable Object.

Seeded household (from `scripts/seed.mts`, dates relative to today):

- Household `La maison`, created by `Laura`, who is its owner. `Jules` and `Léo` joined with its invitation code, which stays live (`H` sessions can read it from `/api/household`).
- Members: `Laura` (rose), `Jules` (ciel), `Léo` (menthe). The app shows the signed-in member as `Toi`. Only Laura has a push device.
- Chores: `Vaisselle` (every day 20:00, week turns, **Léo's week** this week; tomorrow is swapped to Laura), `Poubelles` (Mon/Thu 20:00, week turns), `Linge` (Wed/Sun 10:00, week turns), `Nourrir le chat` (08:00 and 18:30), `Mettre la table` (19:30, reminder on), `Salle de bain` (Fri 17:00), `Passer l'aspirateur` (Sat 11:00), `Faire les courses` (Sat, no time). The chore ids are `vaisselle`, `poubelles`, `linge`, `chat`, `table`, `sdb`, `aspi`, `courses`.
- Completions: every occurrence from the Monday of last week through yesterday is done, except the first occurrence the seed walks yesterday. When that one is Léo's, `À toi hier` shows it as an unticked card (for example `Nourrir le chat 08:00`, so `2 sur 3`). When it is someone else's, its `Les autres` row ends `oublié`. Today only `chat` is done.
- The date-stable target for a fresh run is **today's `Vaisselle` as Léo**: it exists every day, belongs to Léo all week, and starts unticked.

## Evidence

Proof goes in `.cloudflare/verify/<run-id>/evidence/<feature>/`. `H up` prints that path. `.cloudflare/` is gitignored, and `H down` keeps it.

- Screenshots: `preview_snapshot` with `save: true` returns `screenshotPath`. Copy it in with a name: `H keep <feature> "<screenshotPath>" 2-after.png`.
- Server rows: `H rows completions vaisselle:<today> > .cloudflare/verify/<run-id>/evidence/<feature>/3-server-row.json`.
- Dev log lines (push attempts, Worker errors): `H log 40`. The full log stays at `<run>/dev.log`.

Proof standards:

- Drive the real user path: taps on the visible controls. Don't call `toggleDone`, write IndexedDB, or push rows over the socket to stand in for a tap. `H rows` only reads.
- Capture the action and the resulting state: a before screenshot, an after screenshot, and the server row with its `by` and `at`.
- Prove side effects through `H rows`, not the UI alone. For a mutation, a reload (`preview_navigate`) or another member's view (`H login laura`) is the second user-facing view.
- Nothing is mocked. In dev, push delivery goes to `https://push.invalid/...` and fails by design. The dev log shows `push failed ... Home.nudge`. A nudge proves the attempt (toast, `nudges` row, that log line), not delivery to a phone.
- Record the feature id and entry point with each artifact. Report a path you couldn't reach as unverified, with the reason. Don't count it as covered through a different entry point.

## Cleanup

1. Close your preview tab: `t3_preview_close` with your `tabId`.
2. `H down`. It kills only the recorded pid tree (`taskkill /PID <pid> /T /F` on Windows, the process group elsewhere), waits for it to exit, then deletes `<run>/state` and `<run>/.dev.vars` (secrets) and `current.json`. It keeps `evidence/`, `dev.log`, `migrate.log`, `seed.log` and `run.json`. It never kills by process name. Also run it after a failed `up`.
3. Check that the evidence survived: `ls .cloudflare/verify/<run-id>/evidence/<feature>`.

Old run dirs pile up under `.cloudflare/verify/`. Delete one only when the user no longer needs its proof.

## Helpers

| Script                          | Invocation                                                                                                                                                            | Purpose                                                                                                             |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `scripts/colibri-verify.mjs`    | `H up [--port N]`, `H doctor`, `H login <laura\|jules\|leo>`, `H rows [collection] [key] [--match text]`, `H keep <feature> <file> [name]`, `H log [lines]`, `H down` | Lifecycle, readiness, sign-in expression, server-side reads, evidence filing. The usage is also in the file header. |
| `scripts/vite.verify.config.ts` | used by `H up` via `--config`, with `COLIBRI_VERIFY_RUN=<run dir>`                                                                                                    | Verification scaffolding: the project's Vite config with per-run Cloudflare state and `.dev.vars`.                  |

Run them with `node`. They need Node 24 or later (`scripts/*.mts` relies on type stripping) and `pnpm install` done.
