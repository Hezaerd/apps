# Mood and journal

At the bottom of each day the user picks a mood face ("Mon humeur") and writes in three journal boxes: what they are proud of, what they are grateful for, and a brain dump. The mood face also shows on that day in the month view.

## Sub-features

- `mood-pick` selects one of five moods.
- `mood-clear` taps the selected mood again to clear it.
- `journal-write` saves each of the three text fields when the field loses focus.

## How to get to it (user POV)

- Day page, card "Mon humeur": buttons `Épuisée` 😴, `Bof` 😕, `Ça va` 🙂, `Bien` 😊, `Super` 🤩.
- Day page, textboxes `Ma fierté du jour…`, `Merci pour…`, `Ce qui me trotte dans la tête`.
- Month view, the day cell shows the chosen face.

## Driving it with T3 preview

Preconditions:

- Baseline state, tab on `/day/<today>`, `ipad-air` portrait.
- `dayNotes` store has no row for `<today>`.

- **Pick mood.** Click `role=button[name="Bien"]`. It becomes `aria-pressed="true"`, and the others stay `false`.
- **Switch mood.** Click `button "Super"`. `Super` is pressed and `Bien` is not.
- **Write journal.** Click textbox `Merci pour…`, `type` `le soleil`, then click textbox `Ce qui me trotte dans la tête` to blur the first. Type `appeler mamie` there, then click textbox `Ma fierté du jour…` to blur it, and leave that one empty.
- **Persistence.** Reload `/day/<today>`. `Super` is pressed, and the two textboxes hold their text. `dayNotes` has one row keyed by `<today>`: `{ mood: 5, grateful: "le soleil", brainDump: "appeler mamie", proud: "" }`.
- **Month face.** Click `link "Mois"`. The cell `link "<long day>, 0 créneaux"` for today shows 🤩.
- **Clear mood.** Back on the day, click `button "Super"` again. Nothing is pressed, and after reload `dayNotes.mood` is `null`.
- **Proof.** Save `journal-after-reload.png` and `journal-idb.json` (`dayNotes`).

## Gotchas

- Journal text is saved on blur, not per keystroke. Navigating or reloading while the field still has focus can drop the last edit. Blur first, then reload.
- Clicking a mood button does not blur a textarea in every case. Blur explicitly by clicking another field.
- `dayNotes` rows are keyed by date (no `id`), and a row only exists once something was set.
