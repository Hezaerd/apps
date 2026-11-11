# Priorities and to-do

Each day has three numbered priority slots ("Mes 3 priorités") and an open to-do list ("À faire"). The user types a task and presses Enter, ticks it done, removes it, or carries an unfinished task from a past day over to today.

## Sub-features

- `task-priority-add` fills priority slot 1, 2 or 3.
- `task-todo-add` adds a plain to-do.
- `task-done` ticks a task, which strikes it through.
- `task-remove` deletes a task with `×`.
- `task-carry-over` moves a late, unfinished task to today as a plain to-do.

## How to get to it (user POV)

- Day page, card "Mes 3 priorités": empty slots are textboxes `Priorité 1`, `Priorité 2`, `Priorité 3`.
- Day page, card "À faire": textbox `Nouvelle tâche` (placeholder `Ajouter…`).
- Any past day page (`‹` / `Jour précédent`) for carry-over.

## Driving it with T3 preview

Preconditions:

- Baseline state, tab on `/day/<today>`, either device size.
- `tasks` store is empty.

- **Add priority.** `type` `Réviser les fiches` into `role=textbox[name="Priorité 1"]`, then `press` `Enter`. Slot 1 becomes a checkbox row `Réviser les fiches` with a `button "Retirer « Réviser les fiches »"`; textbox `Priorité 1` is gone.
- **Add to-do.** `type` `Acheter des surligneurs` into `role=textbox[name="Nouvelle tâche"]`, then `press` `Enter`. The row appears in the "À faire" list and the input is empty again.
- **Tick.** Click the checkbox of `Acheter des surligneurs` (role `checkbox`, inside the row's label). It shows `✓` and the text gets class `is-done`.
- **Remove.** Click `button "Retirer « Réviser les fiches »"`. Slot 1 is back to textbox `Priorité 1`.
- **Carry over.** Click `link "Jour précédent"`, add to-do `Finir l'exercice 3` there, and leave it unticked. The row shows `button "Reporter « Finir l'exercice 3 » à aujourd'hui"` (`→ Aujourd'hui`). Click it. The row leaves yesterday. Open today (`Revenir à aujourd'hui`), and the task is under "À faire" with no priority.
- **Persistence and proof.** Reload `/day/<today>`. `tasks` rows: `Acheter des surligneurs` `{ done: true, priority: null }` and `Finir l'exercice 3` `{ date: "<today>", priority: null, done: false }`; `Réviser les fiches` is absent. Save `tasks-after-reload.png` and `tasks-idb.json`.

## Gotchas

- Tasks are only created on Enter (form submit); typing alone stores nothing. Blank or whitespace-only titles are ignored.
- Carry-over shows only for unfinished tasks dated before today. A ticked late task has no `→ Aujourd'hui` button.
- A carried priority arrives as a plain to-do (`priority: null`) by design. Do not report it as a lost priority.
- `Retirer` deletes at once with no undo or confirmation.
