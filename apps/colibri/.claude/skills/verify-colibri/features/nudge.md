# Relancer (nudge)

`Relancer` sends a push reminder to whoever's turn it is for a chore today that isn't done yet. The button turns into `Relancé à HH:MM`, and a toast confirms `Envoyé à <name>` with the chore title. The server refuses a nudge during quiet hours, during a cooldown, to yourself, or to a member with no notification device. Each refusal has its own toast.

## Sub-features

- `nudge-row` uses the `Relancer` button at the end of a `Les autres` row.
- `nudge-sheet` uses `Relancer <name>` inside the occurrence sheet.
- `nudge-sent` shows the toast `Envoyé à <name>`, the button becoming `Relancé à HH:MM`, and a `nudges` row.
- `nudge-no-devices` shows `<name> n'a pas les notifications` for a member without a device.
- `nudge-cooldown` shows `Déjà relancé` with `Encore possible à HH:MM`.
- `nudge-quiet` shows `Pas maintenant`. Nobody is nudged between 22:00 and 07:00 in the household's zone.

## How to get to it (user POV)

- On `Aujourd'hui`, tap `Relancer` on another member's row under `Les autres`.
- Open that row's sheet and tap `Relancer <name>`.

## Driving it with T3 preview

Preconditions:

- Baseline preconditions hold, signed in as `leo`.
- Under `Les autres`, a today row of Laura's is not done and shows `Relancer`. On a fresh seed this is usually `Mettre la table` (19:30). Turns rotate daily, so read the row's member name before you click. Laura is the only member with a device.
- The household clock (`America/Puerto_Rico` unless changed) is between 07:00 and 22:00.

- **Nudge from the row.** Run `preview_act` `{action: "click", selector: "button[aria-label=\"Relancer Laura\"]"}`. With several Laura rows, scope it: `li:has-text("Mettre la table") button[aria-label="Relancer Laura"]`. Read the toast with `preview_evaluate` `document.querySelector('output.toast')?.textContent`. It reads `Envoyé à Laura« Mettre la table », sur ses appareils.` The row's end becomes `Relancé à HH:MM`.
- **Server row.** `H rows nudges table:<today>` shows `from` = Léo's id, `to` = Laura's id, and `at` = the tap time.
- **Delivery attempt.** `H log 30` contains `push failed ... at Home.nudge`. The seeded device is `https://push.invalid/laura`, so delivery fails by design. That line proves the Worker tried. It does not prove a phone received anything.
- **Cooldown.** Click the same row's button again, now labelled `Relancé à HH:MM`: `preview_act` `{action: "click", selector: "li:has-text(\"Mettre la table\") button.nudge"}`. The toast reads `Déjà relancéEncore possible à HH:MM.`, one hour after the first nudge. No second `nudges` row is written. The cooldown is per occurrence, whoever sends it.
- **No device.** Find a today, not-done occurrence of Jules's under `Les autres` and click `button[aria-label="Relancer Jules"]`. The toast reads `Jules n'a pas les notifications`. No `nudges` row is written for it.
- **Proof.** Save a snapshot with the toast on and one of the row after, plus the `H rows nudges` output and the log line, under `evidence/nudge/`.

## Gotchas

- The toast lasts 2.6 seconds, or 5 with an action. Read it right after the click, in the next tool call.
- Quiet hours and the date use the household's zone, not the browser's. The default is `America/Puerto_Rico` (UTC-4). Near 22:00 there, or near midnight, refusals and `Relancer` visibility change. Report the household-zone time with any refusal. To reach `nudge-quiet` on purpose, set the household zone through the dev-only `POST /api/push/dev-time-zone` with body `{"timeZone": "<zone where it is 22:00-07:00>"}` and a member cookie. Record it as setup, not proof, and restart the run afterwards.
- Jules may have no not-done occurrence today. Then `nudge-no-devices` is unreachable from the seed. Report it as unverified with that reason. Don't swap in a different member.
- Relancer shows only for today's occurrences of other members. `Les autres` on another strip day never shows it.
- The dev Worker accepts the unreachable `push.invalid` endpoint only because `import.meta.env.DEV` is true. Production would reject it.
