# Layout overflow sweep

Cozycal runs as an installed PWA on phones and iPads. No page or dialog may scroll sideways or show clipped or off-screen content at any width from 320 px to 820 px. This recipe proves layout only: [`../scripts/overflow-sweep.js`](../scripts/overflow-sweep.js) opens each page in a same-origin iframe at each width, opens the day page's dialogs with scripted clicks, and scans every rendered element.

## Sub-features

- `overflow-routes` scans day, week, month, account (`Réglages`) and focus at each width.
- `overflow-dialogs` scans the new-block dialog, its subject form, the edit-block dialog and the decoration tray on the day page.
- `overflow-long-content` seeds long titles and unbroken words so overflow bugs show.

## How to get to it (user POV)

- Day, week and month pages through `navigation "Vue"`, account through `link "Réglages"`, focus at `/focus`.
- Day page dialogs: `button "+ Ajouter un créneau"`, `+ Nouvelle matière` inside it, a block in the grid or list, `button "Décorer"`.

## Driving it

Preconditions:

- A run is up. The headless command needs nothing else.
- For the preview steps: baseline state, `ipad-air` portrait, tab on `/day/<today>`, and the tab is shown (`preview_open` with `open: true` returns `visible: true`).

- **Headless, one command.** `node .claude/skills/verify-cozycal/scripts/sweep.mjs --run <id>` seeds the long content, runs the sweep and writes `evidence/layout-overflow-result.json`. Add `--widths 320,390` to narrow it. Exit code 0 is clean, 1 means findings, 2 means it could not run. Prefer it. The next four steps do the same in the preview tab.
- **Seed long content.** The strings are `SEED` in [`../scripts/sweep.mjs`](../scripts/sweep.mjs). Create a block for today through [Day plan blocks](./day-plan.md) with title `SEED.blockTitle` and a new subject `SEED.subject` (any swatch). Through [Priorities and to-do](./tasks.md), add to-do `SEED.todo` and priority 1 `SEED.priority`. The grid shows the block, and both rows show.
- **Install the sweep.** Read `scripts/overflow-sweep.js` and pass its whole text as `preview_evaluate { expression: <file text> }`. It returns `{}` and defines `window.overflowSweep`.
- **Start it.** `preview_evaluate { expression: "overflowSweep()", awaitPromise: false }` returns `"started"`. Pass widths to narrow it, as in `overflowSweep([320, 390])`. Defaults: 320, 360, 375, 390, 430, 640, 768, 820.
- **Poll.** Every 15 s or so, `preview_evaluate { expression: "window.overflowSweepResult" }`. It is `null` while running. The default sweep takes over a minute in a shown tab. `{ error }` means the run threw; fix the cause and start again.
- **Read the result.** `{ widths, scans, states, findings }`. Clean is `findings: []` with `scans: 66` and `states` holding `day`, `week`, `month`, `account`, `focus`, `day:new-block`, `day:new-block+subject-form`, `day:edit-block`, `day:decor-tray`. A missing `day:edit-block` means the long block was not seeded, so the run proves nothing about it.
- **Read a finding.** `{ state, w, docOverflow, problems }`: the route path or dialog label, the iframe width, how many pixels the document scrolls sideways (above 0 is a bug), and the first five problems. Problems name the innermost flagged elements, since an overflowing child makes every ancestor spill too. Each problem is `{ kind, el }` where `el` is the tag and class list, plus `left` and `right` for `offscreen` (the box leaves the viewport) or `over` in pixels for `scrolls-x` (a scroll container overflows sideways), `clipped` (hidden overflow without an ellipsis) and `spills` (visible overflow over 8 px). Reproduce one with `preview_resize { mode: "freeform", width: <w>, height: 844 }` on that state and a screenshot.
- **Proof.** Save the result as `layout-overflow-result.json`, and a screenshot of each distinct finding at its width as `layout-overflow-<state>-<w>.png`.

## Gotchas

- `preview_evaluate` times out after 15 s. Always start the sweep with `awaitPromise: false` and poll; never await it.
- A hidden tab ignores clicks, key presses and `preview_resize`, and its dialogs never finish closing. `type` and `select` still land, which makes seeding look half done. Show the tab before seeding, or use the headless command. The sweep itself still runs hidden, but throttled timers stretch it to about 30 minutes.
- Without the long seeded content the week-page overflow does not show. Seed all four strings first.
- The allowlist at the top of the script hides only these: text longer than an `input.input` (it scrolls inside the input), and the decoration tray's sticker shelf with everything inside it (it scrolls sideways on purpose). Apart from the allowlist, the sweep skips any box of one pixel, which is how a custom control hides its form value. Add an entry only with its `why`, and never to silence a finding you have not explained.
- The decoration tray is scanned at 768 and 820 only. The app has no `Décorer` button on a narrower page, so `day:decor-tray` in `states` says nothing about phones.
- The headless command runs as a touch device, where scrollbars overlay the page. In a mouse tab, a page that shows its scrollbar is 15 px narrower than its frame, so findings there read 15 px too large.
- The dialogs open through scripted `.click()` inside iframes. That is enough to measure layout, not to prove the dialogs work; use the feature recipes for that.
- Not reached: the decorated-page picture dialog (needs a decoration), the signed-in account screen, and the focus screen with a running session. Check those by hand at 320 px and 390 px and report them as not swept.
