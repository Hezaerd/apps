# Day plan blocks

The "Mon horaire" section of a day page lets the user plan study slots: a title, an optional coloured subject, an optional room (« Salle »), a start and end time, and an optional reminder. On iPad the slots sit on an hour grid and can be dragged; on iPhone they show as a list. Slots persist on the device and appear on the week and month pages.

## Sub-features

- `plan-create-button` creates a block from `+ Ajouter un créneau`.
- `plan-create-grid` creates a block by tapping an empty hour on the iPad grid.
- `plan-subject-new` creates a subject with a colour from inside the block dialog.
- `plan-edit` reopens a block and saves changes.
- `plan-delete` removes a block.
- `plan-drag` moves or resizes a block on the iPad grid by dragging.
- `plan-phone-list` lists the day's blocks on iPhone and opens them.

## How to get to it (user POV)

- Day page (`/` → `/day/<today>`), "Mon horaire" header, button `+ Ajouter un créneau` (iPad and iPhone).
- iPad only: tap an empty spot on the hour grid.
- Tap an existing block (grid on iPad, list item on iPhone) to edit or delete it.
- iPad only: drag a block's body to move it, or drag its bottom edge to resize.

## Driving it with T3 preview

Preconditions:

- Baseline state, tab on `/day/<today>`, `ipad-air` portrait unless the step says iPhone.
- `blocks` and `subjects` stores are empty.

- **Open dialog (button).** `preview_act { action: "click", locator: 'role=button[name="+ Ajouter un créneau"]' }`. A `dialog "Nouveau créneau"` appears with focus in `textbox "Quoi ?"`. Default times are the next half hour for today, or 9 h on another day.
- **Title.** `preview_act { action: "type", locator: 'role=textbox[name="Quoi ?"]', text: "Chapitre 4" }`.
- **Room.** `preview_act { action: "type", locator: 'role=textbox[name="Salle"]', text: "B204" }`. After saving, the grid block and the phone list item show `B204` after the times, and the `blocks` row has `room: "B204"`. An emptied field stores `room: ""` and the room disappears.
- **New subject.** Coordinate-click `+ Nouvelle matière`, type `Maths` into `role=textbox[name="Nom de la matière"]`, coordinate-click swatch `Menthe`, then `Ajouter la matière`. Chip `Maths` is now `aria-pressed="true"`.
- **Times.** Coordinate-click `combobox "Début"`, then coordinate-click option `9 h` in the open popup (see "Time pickers" in `SKILL.md`). Do the same on `combobox "Fin"` with `10 h 30`. The comboboxes now read `9 h` and `10 h 30`.
- **Create.** Re-resolve the `Créer` centre (it moved when the subject row closed) and coordinate-click it. The dialog closes, and the grid shows a mint block `Chapitre 4` with `9 h – 10 h 30 · 1 h 30`.
- **Persistence.** `preview_navigate` to `/day/<today>`, then `preview_wait_for { text: "9 h – 10 h 30" }`. IndexedDB `blocks` has one row `{ title: "Chapitre 4", start: 540, end: 630, date: "<today>", remind: false, subjectId: <Maths id> }`, and `subjects` has `{ name: "Maths", color: "mint" }`.
- **Edit.** Click the block (`button` containing `Chapitre 4`). A `dialog "Modifier le créneau"` opens with the saved values. Change the title to `Chapitre 5`, coordinate-click `Enregistrer`, reload, and the grid and the `blocks` row both show `Chapitre 5`.
- **Grid tap.** Click an empty spot of the grid at the 14 h line (`x`, `y` from the `14 h` label's row, to the right of the hours column). The `Nouveau créneau` dialog opens with `Début` near `14 h`.
- **Phone list.** `preview_resize { mode: "preset", preset: "iphone-12-pro" }`. "Mon horaire" shows a list item button `Chapitre 5` with `9 h – 10 h 30 · 1 h 30`, and `Rien de prévu pour l'instant.` when there are no blocks. Click it to get the edit dialog.
- **Delete.** In the edit dialog, coordinate-click `Supprimer`. The block leaves the grid or list and the `blocks` store is empty after reload.
- **Proof.** After reload: a screenshot `day-plan-after-reload.png`, plus `day-plan-idb.json` with the `blocks` and `subjects` rows.

## Gotchas

- Ref, role and selector clicks on buttons inside the Base UI dialog time out without clicking (seen in two runs). Use coordinate clicks resolved by name (SKILL.md › Drive). `type` with a role locator and `select` with `[role=dialog] select >> nth=N` work.
- The block label is the title. With no title it falls back to the subject name, so do not wait for `Maths · Chapitre 4`.
- Start options cover only the visible hours (default 7 h–22 h, from settings). End options begin 15 min after the start. Changing the start past the end pushes the end to start + 1 h.
- A drag shorter than the drag threshold counts as a click and opens the editor. The bottom resize zone is a few pixels tall; use `preview_act { action: "drag" }` or a pointer sequence, and assert the new times after reload.
- Below 640 px wide the grid is replaced by the list, so grid tap and drag do not exist on iPhone.
- On today's page the red "now" line and the NowCard follow the real clock, so screenshots differ by time of day.
