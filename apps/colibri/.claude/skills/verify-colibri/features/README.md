# Colibri verification map

This directory is the maintained source for verifying what a Colibri household member can do. Read this index before driving the app. Then use the matching feature file as the recipe. `H` is `node .claude/skills/verify-colibri/scripts/colibri-verify.mjs`, run from the repo root.

## Baseline preconditions

- `H up` reported `ready`, and `H doctor` exits 0.
- You own a preview tab in the `incognito` profile, resized to 390x844, pointed at the run's port.
- You signed in with `H login <member>` through `preview_evaluate` (`ok: true`), then reloaded with `preview_navigate`.
- The seeded household is untouched unless the recipe's preconditions say otherwise. Today's `Vaisselle` belongs to Léo and is unticked. Only `Nourrir le chat` is done today.
- Never drive an instance this run did not start, including the user's `pnpm dev` on `5173`.

## Driving conventions

- The UI is French. Selectors use ARIA labels and visible text exactly as the app writes them, accents included. Apostrophes are straight (`Aujourd'hui`, `C'est fait`).
- Act with `preview_act` using `selector`, or `x`/`y` where a recipe says so. Wait with `preview_wait_for` on text, never a fixed sleep.
- Two buttons can share a name. `Annuler` is both the sheet's close button and the toast's undo. `Supprimer` is both the swipe action and the editor's delete. Scope selectors as the recipes do (`[role="dialog"] ...`, `output.toast.on button.toast-action`).
- Occurrence keys are `<choreId>:<YYYY-MM-DD>`, with `:<slot>` appended for a second or later time slot (`chat:2026-11-17:1`). New chores get a UUID id, so find them with `H rows chores --match "<title>"`.
- Restart from a fresh run (`H down`, `H up`) rather than undoing mutations by hand when a recipe needs the baseline again.

## Proof and skip reporting

- Capture a before screenshot, an after screenshot, and the `H rows` output for the row the action wrote. File them under `evidence/<feature-id>/` with `H keep`.
- A mutation's second view is a reload (`preview_navigate`) or another member (`H login laura`, then reload).
- Report the feature id and entry point with every artifact.
- Report an unreachable entry point with what you tried and the unmet precondition. Don't report it as verified through another entry point.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing what the user sees. It then has exactly four H2 sections in this order.

1. `Sub-features` lists short ids, one line each.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with T3 preview` starts with `Preconditions:`, then labeled bullets that pair each user action with an exact tool call and observable result.
4. `Gotchas` lists traps that waste or invalidate a run.

## Features

- [Tick a chore on Aujourd'hui](./today-tick.md) covers the day view, ticking and unticking your own chore, the day strip, and persistence. This was proven end to end when the skill was generated.
- [Occurrence sheet](./occurrence-sheet.md) covers opening one occurrence, marking it done for someone else, reassigning, and the `?open=` deep link.
- [Relancer (nudge)](./nudge.md) covers nudging whoever's turn it is from the row and from the sheet, plus the refusals.
- [Manage chores on Corvées](./chores-manage.md) covers creating, editing, archiving, deleting by swipe or editor, undo, and the starter suggestions.
- [Account and Réglages](./account.md) covers the household list, invitations, the owner's controls, sync status, notifications, sign-out, and the passkey flows the harness cannot drive.
