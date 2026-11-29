# Occurrence sheet

Tapping a chore on `Aujourd'hui` opens a bottom sheet for that one occurrence. It shows the emoji, title, date, time and whose turn it is. Its primary button marks the occurrence done or undoes it. When it is someone else's chore, that button says you did it in their place. The `Quelqu'un d'autre s'en occupe ?` row hands the occurrence to another member.

## Sub-features

- `sheet-open` opens from your card, from a `Les autres` row, or from a `/?open=<key>` link (the link a notification opens).
- `sheet-done` uses `C'est fait` on your own occurrence.
- `sheet-instead` uses `Je l'ai fait à la place de <name>` on someone else's occurrence.
- `sheet-undo` uses `Annuler · fait par <name>` on a done occurrence.
- `sheet-reassign` hands the occurrence to another member with the segmented buttons.
- `sheet-close` closes with Escape or a tap outside, which clears `?open=` from the address.

## How to get to it (user POV)

- Tap the text of a card under `À toi ...` (not the round check).
- Tap a row under `Les autres`.
- Open a notification, which lands on `/?open=<choreId>:<YYYY-MM-DD>[:slot]`.

## Driving it with T3 preview

Preconditions:

- Baseline preconditions hold, signed in as `leo`.
- Today's `Mettre la table` (`table:<today>`) is Laura's turn or Jules's, and not done.

- **Open your own.** Run `preview_act` `{action: "click", selector: "button.card-open:has-text(\"Vaisselle\")"}`. A `dialog` appears with heading `Vaisselle`, facts `<Jour d mois> · 20:00 · Ta semaine, jour <n> sur 7`, and a button `C'est fait`. The URL gains `?open=vaisselle:<today>`.
- **Done from the sheet.** Click `[role="dialog"] button.primary`. The sheet closes. The card is ticked, and `H rows completions vaisselle:<today>` shows `by` = Léo.
- **Undo from the sheet.** Reopen the card. The primary button reads `Annuler · fait par toi`. Click it. The card is unticked, and the row's `v` is `null`.
- **Someone else's.** Click `preview_act` `{action: "click", selector: "button.line-open:has-text(\"Mettre la table\")"}`. The primary button reads `Je l'ai fait à la place de <Laura|Jules>`, and a `Relancer <name>` button sits beside it. Click the primary. `H rows completions table:<today>` shows `by` = Léo, not the assignee.
- **Reassign.** Reopen `Vaisselle`. Under the legend `Quelqu'un d'autre s'en occupe ?`, click `[role="dialog"] fieldset.reassign button:has-text("Laura")`. That button becomes `aria-pressed="true"`. Close with `preview_act` `{action: "press", key: "Escape"}`. `Vaisselle` moves under `Les autres` with `Laura`. `H rows overrides vaisselle:<today>` shows `assignee` = Laura's id and `by` = Léo's id.
- **Deep link.** Run `preview_navigate` to `path: "/?open=chat:<today>:1"`. The sheet opens on `Nourrir le chat` with `18:30` and the second slot's turn note.
- **Proof.** Capture `preview_snapshot` `save: true` with the sheet open, then again after the action. Keep both with the `H rows` output under `evidence/occurrence-sheet/`.

## Gotchas

- The sheet title includes the emoji in an `aria-hidden` span. Match on the title text, not the whole heading string.
- An invalid or unknown `?open=` key opens nothing and shows no error. Check the key format (`choreId:YYYY-MM-DD`, then `:1` for the second slot) before you report a failure.
- `Relancer` appears in the sheet only for today's not-done occurrence of another member. Past and future days never show it.
- Reassigning back to the member whose turn it is deletes the override instead of writing one. `H rows overrides <key>` then shows `"v": null`. That is a successful undo, not a lost write.
- The sheet keeps its last content while it slides away. Wait for the `dialog` to leave the tree before you snapshot the page behind it.
