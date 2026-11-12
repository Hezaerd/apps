---
name: verify-cozycal
description: Launch an isolated Cozycal dev instance (Vite + Cloudflare Worker, local D1) and drive the French study-agenda web app in the T3 Code preview browser, or in headless Chrome when the tab cannot be shown or the proof needs touch gestures or motion, to prove a feature works end to end, with screenshots and IndexedDB evidence. Use when asked to verify, check, demo or screenshot a Cozycal change in the real app rather than only in unit tests, or to check its pages and dialogs for sideways scrolling, clipped or off-screen content on phones.
---

# Verify Cozycal

Cozycal is a local-first study agenda (React + TanStack Router/DB) served by a Cloudflare Worker. The user surface is the web app at iPad and iPhone sizes; UI copy is French. All planner data lives in the browser's IndexedDB database `cozycal` (stores `blocks`, `subjects`, `tasks`, `dayNotes`, `sessions`, `decorations`, `strokes`, `assets`, `settings`). The Worker only serves `/api/*` (health, passkey auth, sync, images, push, calendar feed) and uses local D1 for accounts.

Feature recipes live in [`features/`](features/README.md). Read the index, then the feature file you are proving.

All commands run from the repo root. `H` below means:

```sh
node .claude/skills/verify-cozycal/scripts/cozycal-verify.mjs
```

## Launch

Prerequisite once per checkout: `pnpm install --frozen-lockfile`.

```sh
node .claude/skills/verify-cozycal/scripts/cozycal-verify.mjs up --run <id>      # --port <n> optional
```

`up` does, in order:

1. Creates `.cloudflare/verify/<id>/` with an empty `state/` and an `evidence/` folder.
2. Applies `migrations/d1/` to `state/` with `cf d1 migrations apply … --local --persist-to`.
3. Generates a random `SETUP_CODE` (sign-up invitation code) and a real VAPID key pair, passed as environment variables. It never reads or writes `.dev.vars`.
4. Starts Vite detached with [`scripts/verify.vite.config.ts`](scripts/verify.vite.config.ts): the project's `vite.config.ts` with the Cloudflare plugin's state moved to `state/`. A free port is picked unless you pass `--port`.
5. Waits until every doctor check passes. Ready means usable: the Worker answers `/api/health`, the app shell and `src/app/main.tsx` compile, and D1 has the `users`, `credentials`, `auth_sessions`, `challenges` and `feeds` tables.

It prints JSON with `ready: true`, `url`, `port`, `pid`, `setupCode` and `evidence`. First start takes 10–60 s while Vite optimizes deps. On failure it prints the failing checks and the tail of `vite.log`, then exits 1. Run `down` for that id before retrying.

Do not use `pnpm dev` for verification. `cf dev` cannot take a port and writes to the developer's own `.cloudflare/state`.

Isolation: each run has its own port, D1/DO/R2 state and log, so runs can sit beside each other and beside the user's `pnpm dev`. Browser data is per origin (`http://localhost:<port>`). Always open the preview in the **incognito** profile so nothing lands in the user's default profile, and the page starts empty.

## Doctor

Run this first whenever anything looks off. It is read-only.

```sh
node .claude/skills/verify-cozycal/scripts/cozycal-verify.mjs doctor --run <id>
node .claude/skills/verify-cozycal/scripts/cozycal-verify.mjs list              # every run and whether it is alive
```

It checks: the server PID is alive; the port's listener is that PID (not someone else's server); `/api/health` returns `{"ok":true}`; `/day/<today>` serves `<title>Cozycal</title>`; `/src/app/main.tsx` compiles; D1 migrations are applied. It also prints the commit the run started at and the current HEAD. Vite serves the working tree with HMR, so edits show up without a restart. Exit code 1 means do not drive this instance. `down` it and `up` a new one.

## Drive

Use T3 Code's preview tools (load them with ToolSearch: `preview_open`, `preview_resize`, `preview_snapshot`, `preview_act`, `preview_wait_for`, `preview_evaluate`, `preview_navigate`, `t3_preview_close`).

1. Open a new incognito tab on the run's port. Keep the returned `tabId` and pass it to every call:
   `preview_open { target: { kind: "environment-port", port: <port>, path: "/" }, profileId: "incognito", reuseExistingTab: false, open: false }`.
   `/` redirects to `/day/<today>`.
2. Pick the device size. The layout switches below 640 px wide:
   - iPad (paper page, hour grid `Schedule`, NowCard in the side column): `preview_resize { mode: "preset", preset: "ipad-air", orientation: "portrait" }` gives 820×1180.
   - iPhone (compact quick view, `PlanList`, NowCard on top): `preview_resize { mode: "preset", preset: "iphone-12-pro" }`.
3. Confirm the page is empty before a journey that assumes it is (see Evidence for the IndexedDB reader). A reused port in a long-lived incognito session can still hold rows.
4. Find elements by accessible name in `preview_snapshot`'s `accessibilityTree`, then act:
   - Prefer role locators, which need no snapshot: `locator: 'role=button[name="+ Ajouter un créneau"]'`, `locator: 'role=textbox[name="Quoi ?"]'`. `aria-ref=<ref>` from a fresh snapshot works too, and so does a simple CSS `selector` such as `button.link-button`. CSS with a descendant combinator (`[role=dialog] input`) was rejected as an invalid selector; use a role locator for that. Text fields: `action: "type"`, then `action: "press", key: "Enter"` where a recipe submits with Enter.
   - Time pickers (`combobox "Début"`, `"Fin"`, `"Ma journée commence à"`, `"Et finit à"`) are Base UI selects, not native `<select>`, so `action: "select"` does not apply. Coordinate-click the combobox, then read the target option's centre from the open popup and coordinate-click it. The open popup is the `.time-select-positioner` with `data-open`; closed ones stay mounted but `hidden`:
     ```js
     (() => {
       const p = [...document.querySelectorAll('.time-select-positioner')].find((p) =>
         p.hasAttribute('data-open'),
       );
       const o = [...p.querySelectorAll('[role=option]')].find(
         (o) => o.textContent.replace('✓', '') === '9 h',
       );
       const list = o.closest('.time-select-popup');
       list.scrollTop +=
         o.getBoundingClientRect().top -
         list.getBoundingClientRect().top -
         (list.clientHeight - o.offsetHeight) / 2;
       const r = o.getBoundingClientRect();
       return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)];
     })();
     ```
     It scrolls only the list. `scrollIntoView` would also scroll the page at phone width, and the anchored popup then moves after the centre is read, so the click lands a row off. Option text is the `"9 h"` / `"10 h 30"` label, followed by `✓` on the selected one. Read the chosen value back from the combobox's `textContent`.
   - **Buttons inside the block dialog** (`+ Nouvelle matière`, colour swatches, `Ajouter la matière`, `Créer`, `Enregistrer`, `Supprimer`, `Annuler`): ref, role and selector clicks all time out without clicking. This was seen on a Base UI dialog in this preview. Click by coordinates instead. Read the centre of the element by name with `preview_evaluate`, and recompute it after anything that changes the layout (adding a subject moves `Créer`):
     ```js
     (() => {
       const b = [...document.querySelectorAll('[role=dialog] button')].find(
         (b) => b.textContent.trim() === 'Créer' || b.getAttribute('aria-label') === 'Créer',
       );
       const r = b.getBoundingClientRect();
       return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)];
     })();
     ```
     Then run `preview_act { action: "click", x, y }`. This is still a real pointer click on the named element; only the targeting differs.
5. Wait on visible outcomes with `preview_wait_for { text: "…" }`, not sleeps. Text matching is case-sensitive, French and uses narrow spacing as rendered: `9 h – 10 h 30` uses an en dash.
6. `preview_snapshot` sometimes times out for a while, even on a blank tab. That is the preview tool, not Cozycal. Keep driving with role locators and read state with `preview_evaluate`, then retry the screenshot after the journey. In the seeding run it recovered by then. If it never does, report the screenshot as missing; do not swap in a different proof and call it complete.

Never drive a Cozycal tab or port that this run did not open, such as the user's `pnpm dev` on 5173.

## Drive headless

Use headless Chrome when the preview tab cannot be shown (`preview_open` returns `visible: false`), or when the proof needs touch or motion: a drag, a flick, an animation read mid-flight. A hidden tab renders no frames, so dialogs never finish opening and no transition runs.

Write the journey as an `.mjs` file in the run folder, `.cloudflare/verify/<id>/`, and run it with `node`:

```js
import { launch } from '../../../.claude/skills/verify-cozycal/scripts/headless.mjs';

const page = await launch({ width: 390, height: 844, touch: true });
try {
  await page.goto('http://localhost:<port>/');
  await page.tap('button', '+ Ajouter un créneau');
  await page.waitFor(`document.activeElement?.matches('[role=dialog] input')`);
  await page.type('Chapitre 4');
  await page.tap('[role=dialog] button', 'Créer');
  await page.waitFor(`document.querySelector('.plan-item')`);
  await page.screenshot(new URL('./evidence/day-plan-created.png', import.meta.url));
} finally {
  await page.close();
}
```

- iPhone is `{ width: 390, height: 844, touch: true }`. iPad with a mouse is `{ width: 820, height: 1180, touch: false }`; use `click` there, not `tap`.
- Act with `tap`, `click`, `type`, `press`, `drag` and `mouseDrag`. They send real input events. `evaluate` is for reading state, never for clicking.
- `tap` and `click` take a CSS selector and an optional exact text, or an `[x, y]` point from `point(selector, text)`. They wait up to about 4 s for the element to stop moving, and throw if it ends up off screen.
- `drag(from, to, { sample })` reads `sample` after each move while the finger is down. Use it to prove an element follows the finger. It returns the real duration as `tookMs`; pass `durationMs: 0` for a flick.
- Read motion by calling `evaluate` a few times after the input and comparing the values.
- Each launch starts with an empty profile, and its data is gone after `close`. Create the data a journey needs in the same file.
- It needs Chrome or Edge. Set `CHROME_PATH` if neither is in a standard place.

The helpers are documented in [`scripts/headless.mjs`](scripts/headless.mjs).

## Evidence

Each run stores proof in `.cloudflare/verify/<id>/evidence/`, which `down` keeps. Name files `<feature-id>-<what>.<ext>`.

- **Screenshot:** `preview_snapshot { save: true }` returns `screenshotPath` under `~/.t3/userdata/browser-artifacts/`. Copy that file into `evidence/`. Take one before the action when the "before" state matters, and one after a full reload (`preview_navigate` to the same path) so the proof shows stored data, not React state.
- **Stored rows (the side effect):** read IndexedDB in the page and write the JSON to `evidence/<feature>-idb.json` together with the feature id, the entry point and the origin:
  ```js
  (async () => {
    const db = await new Promise((r, j) => {
      const q = indexedDB.open('cozycal');
      q.onsuccess = () => r(q.result);
      q.onerror = () => j(q.error);
    });
    const all = (s) =>
      new Promise((r, j) => {
        const q = db.transaction(s).objectStore(s).getAll();
        q.onsuccess = () => r(q.result);
        q.onerror = () => j(q.error);
      });
    const out = {
      origin: location.origin,
      blocks: await all('blocks'),
      subjects: await all('subjects'),
      tasks: await all('tasks'),
      dayNotes: await all('dayNotes'),
      sessions: await all('sessions'),
    };
    db.close();
    return out;
  })();
  ```
  Reading is fine. Never write IndexedDB or call collection methods to set up or "fix" state. Create it through the UI.
- **Worker side:** `vite.log` in the run folder, plus the local explorer API on the run's port. For read-only D1 SQL, POST `{"sql":"SELECT …"}` to `/cdn-cgi/local/explorer/api/d1/database/c6a69df7-2e34-489a-a349-1f33a0c38332/raw`. For request traces, POST `/cdn-cgi/local/explorer/api/local/observability/query`.

Proof standards:

- Drive the real user path: buttons, inputs and links a person would use. No `preview_evaluate` clicks, no writes to collections, no test-only endpoints.
- Capture the action and the resulting state: what was clicked or typed, the visible result, and the stored row after a reload.
- Verify side effects. A task is proved by its row in `tasks`, not by the text on screen alone.
- Cover every entry point the feature file lists, or report the skipped ones by name with the reason. A proof through one convenient entry point is incomplete.
- Nothing is mocked. Push delivery and passkeys need real devices or authenticators; report those as unverified rather than faking them.

## Cleanup

```sh
node .claude/skills/verify-cozycal/scripts/cozycal-verify.mjs down --run <id>
```

`down` kills the process tree it started, by the PID in `run.json` (Windows uses `taskkill /T`, POSIX kills the process group). It never kills by name. It waits for the port to free, deletes `state/`, and stamps `stoppedAt`. `evidence/`, `run.json` and `vite.log` stay. Also close every preview tab you opened with `t3_preview_close { tabId }`.

Run `down` after every failed attempt too, so no Vite or workerd process is left holding a port. `list` shows any run still `running` or `dead (run down)`. To delete old evidence, remove `.cloudflare/verify/<id>/` by hand once it has been reported; nothing deletes it automatically. `.cloudflare/` is git-ignored.

## Helpers

- [`scripts/cozycal-verify.mjs`](scripts/cozycal-verify.mjs): `up`, `doctor`, `down`, `list`, as shown above. Runs on the repo's Node (proven on Node 24, Windows), no extra dependencies. It finds the repo from its own location, so the working directory does not matter.
- [`scripts/headless.mjs`](scripts/headless.mjs): `launch()` for a headless Chrome page with real touch, mouse and key input. See Drive headless.
- [`scripts/sweep.mjs`](scripts/sweep.mjs): seeds long content and runs the overflow sweep headless in one command.
- [`scripts/overflow-sweep.js`](scripts/overflow-sweep.js): browser-side sideways-overflow scan over every page and day-page dialog at phone and iPad widths. Paste it into `preview_evaluate`; [Layout overflow sweep](features/layout-overflow.md) is the recipe.
- [`scripts/verify.vite.config.ts`](scripts/verify.vite.config.ts): verification scaffolding loaded only by `up`. It throws if `vite.config.ts` stops containing the Cloudflare plugin. Update it if the project's plugin setup changes.
