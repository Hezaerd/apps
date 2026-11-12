# Cozycal verification map

This folder is the maintained source for verifying what a Cozycal user can do. Read this index before you drive the app, then follow the matching feature file as the recipe. The launch, doctor, evidence and cleanup mechanics are in [`../SKILL.md`](../SKILL.md).

## Baseline preconditions

- A run is up: `node .claude/skills/verify-cozycal/scripts/cozycal-verify.mjs up --run <id>` printed `ready: true`, and `doctor --run <id>` passes.
- One preview tab is open on the run's port in the `incognito` profile and sized to the device the recipe names (`ipad-air` portrait or `iphone-12-pro`). If the tab cannot be shown, drive the same journey headless (SKILL.md › Drive headless).
- IndexedDB `cozycal` holds no rows for the stores the recipe touches. Check with the reader in SKILL.md › Evidence. Fresh port plus incognito means empty.
- "Today" is the machine's local date. Recipes say `<today>` for `YYYY-MM-DD` and `<week>` for its ISO week (`YYYY-Www`).
- Never drive an instance this run did not start.

## Driving conventions

- Every recipe starts from the baseline unless its preconditions say otherwise. Data a recipe needs is created through the UI in that recipe.
- Target controls by French accessible name from `preview_snapshot`. Use role locators (`role=button[name="…"]`) outside dialogs and for typing anywhere, and coordinate clicks resolved by name for buttons inside the block dialog (see SKILL.md › Drive).
- Quoted UI strings are literal, accents, `…` and `«  »` included.
- Assert after a reload (`preview_navigate` to the same path). The UI updates optimistically, so on-screen text before a reload proves little.

## Proof and skip reporting

- Store artifacts in `.cloudflare/verify/<id>/evidence/` as `<feature-id>-<what>.png|json`. Each JSON records the feature id, entry point and origin.
- UI proof is a saved screenshot after reload. Data proof is the IndexedDB rows for the stores the feature writes.
- Report an entry point you could not drive with the attempted action and the unmet precondition. Do not report it as verified through another entry point.
- If the app lacks a state a journey needs, the journey fails. Record why in that feature's `Gotchas`; do not soften the journey.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph on the user-visible behaviour, then exactly four H2 sections in this order: `Sub-features` (short IDs, one line each), `How to get to it (user POV)` (every entry point), `Driving it with T3 preview` (`Preconditions:` then labelled bullets pairing action, exact tool call and observable result), `Gotchas`.

## Features

- [Day plan blocks](./day-plan.md) covers creating, editing and deleting schedule blocks and subjects from the button, the hour grid and the phone list. **Proven end to end when this skill was created** (create via button, iPad).
- [Priorities and to-do](./tasks.md) covers adding, ticking, removing and carrying over tasks.
- [Mood and journal](./journal.md) covers the mood picker and the three journal fields.
- [Study session](./study-session.md) covers starting from the NowCard, the focus timer, pause and resume, finishing, and the logged result.
- [Week and month views](./calendar-views.md) covers switching views, paging, and drilling back into a day.
- [Layout overflow sweep](./layout-overflow.md) checks every page and day-page dialog for sideways scrolling, clipped or off-screen content from 320 px to 820 px.

Not yet mapped: account sign-up and sign-in with passkeys and live sync (`/account`, "Mon compte"; needs a WebAuthn authenticator the preview may not provide; the setup code is in `run.json`), display settings, reminders and calendar feed (`Réglages`), and page decorating (`Décorer`: stickers, washi, photos, Pencil doodles).
