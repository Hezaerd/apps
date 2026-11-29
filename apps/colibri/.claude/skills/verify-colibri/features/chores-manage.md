# Manage chores on Corvées

`Corvées` lists the household's chores alphabetically. Each row shows the emoji, the days and times, and the avatars of whoever takes turns (only this week's owner for a week-turns chore). `Nouvelle` opens an editor sheet. Tapping a row edits that chore, with `Archiver` and `Supprimer` in the editor. Swiping a row left reveals a red `Supprimer`. Every delete shows a toast `Corvée supprimée` with `Annuler` for 5 seconds. A household with no chores sees one-tap starter suggestions instead.

## Sub-features

- `chores-list` lists active chores alphabetically, with archived ones under `Archivées (<n>)`.
- `chores-create` creates a chore with `Nouvelle`, then `Ajouter`.
- `chores-edit` changes a chore through its row, then `Enregistrer`.
- `chores-archive` archives and unarchives a chore through `Archiver` and `Désarchiver` in the editor.
- `chores-delete-swipe` deletes with a left swipe on a row, then the red `Supprimer`.
- `chores-delete-editor` deletes with `Supprimer` in the editor.
- `chores-undo` brings the chore back with the toast's `Annuler`.
- `chores-suggest` adds a starter chore with one tap when the household has none.

## How to get to it (user POV)

- Tap `Corvées` in the bottom dock, or open `/corvees`.
- Tap `Nouvelle` at the top right.
- Tap a chore row to edit it.
- Swipe a chore row left.

## Driving it with T3 preview

Preconditions:

- Baseline preconditions hold, signed in as `leo`.
- The list shows the eight seeded chores.

- **Open the list.** Run `preview_act` `{action: "click", selector: "nav[aria-label=\"Navigation principale\"] a[href=\"/corvees\"]"}`, then `preview_wait_for` `text: "Poubelles"`. Each row is a button with a full label, such as `Vaisselle, Tous les jours, 20:00, Toi`.
- **Create.** Click `header.title button:text-is("Nouvelle")`. A `dialog` headed `Nouvelle corvée` opens. Every day and every member is pre-selected. Type the name with `preview_act` `{action: "type", selector: "label.field:has-text(\"Nom\") input", text: "Arroser les plantes"}`. Click `[role="dialog"] button[type="submit"]:text-is("Ajouter")`. The sheet closes and `Arroser les plantes` appears in the list. `H rows chores --match "Arroser les plantes"` shows the new chore with a UUID key, `days` 0-6, `start` = today, `turns: "each"` and all three ids in `rotation`.
- **Edit.** Click `button[aria-label^="Arroser les plantes,"]`. The dialog is headed `Modifier`. Toggle a day off with `[role="dialog"] button[aria-label="Dimanche"]` (it becomes `aria-pressed="false"`). Click `Enregistrer`. The row's subline changes, and the server row's `days` no longer contains `0`.
- **Archive.** Reopen the row and click `[role="dialog"] button:text-is("Archiver")`. The chore leaves the list, and `Archivées (1)` appears. The server row has `archived: true`. Open the disclosure, reopen the row, and click `Désarchiver` to bring it back.
- **Delete by swipe.** Drag the row's title onto its own emoji: `preview_act` `{action: "drag", source: "button[aria-label^=\"Poubelles,\"] .what", target: "button[aria-label^=\"Poubelles,\"] .chore-emoji"}`. The row's `li.swipe` gets `data-phase="open"`, and a red `Supprimer` shows at the right. Read where it is with `preview_evaluate` `(() => { const b = document.querySelector('button.swipe-action[aria-label="Supprimer Poubelles"] .swipe-label').getBoundingClientRect(); return { x: Math.round(b.right - 44), y: Math.round(b.top + b.height / 2) }; })()`. Click those coordinates with `preview_act` `{action: "click", x, y}`. The row disappears, and the toast reads `Corvée suppriméePoubellesAnnuler`. `H rows chores poubelles` shows `"v": null`.
- **Undo.** In the very next call, click `output.toast.on button.toast-action` with `timeoutMs: 4000`. The row returns, and `H rows chores poubelles` shows the full chore again.
- **Delete from the editor.** Open a row and click `[role="dialog"] button.danger:text-is("Supprimer")`. The sheet closes, and the same toast and tombstone appear.
- **Proof.** Snapshot the list before and after each mutation with `save: true`. Keep the shots and the `H rows chores ...` output under `evidence/chores-manage/`.

## Gotchas

- The swipe `Supprimer` button lies under the row content and is `inert` until the row is open. A selector click on `button.swipe-action` times out as obscured. Click the exposed red label by coordinates, as above.
- The undo window is 5 seconds. Running `H rows` between the delete and the undo lets it expire. Undo first, then read the rows.
- `Annuler` appears twice while the editor is open: the sheet's close button and, after a delete, the toast's undo. Scope it with `[role="dialog"]` or `output.toast.on`.
- `chores-suggest` needs a household with no chores, and the seed always creates eight. From the baseline, it is unreachable. Reaching it means deleting all eight through the UI first. Don't add a seed variant to skip that; report it as unverified if you didn't do it.
- `Rappel à l'heure` appears only once at least one time is set. The time input is native `type="time"` and steps by 15 minutes. Type `20:00` into `[role="dialog"] input[type="time"]`.
- New chores default to `🧹`. To change it, use the native emoji keyboard in the `Symbole` field beside `Nom`. `Tours` (`Chacun son tour` or `Une semaine chacun`) shows under `Qui s'en occupe` only while two or more members are picked. With nobody picked, the chore is saved with `rotation: []` and lands under `Qui veut` on Aujourd'hui.
