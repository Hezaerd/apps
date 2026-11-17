# Tick a chore on Aujourd'hui

`Aujourd'hui` shows the signed-in member's chores for a day under `À toi aujourd'hui · <done> sur <total>`, and everyone else's under `Les autres`. Ticking a chore's round check marks it done with the time, strikes it through, and syncs a completion that every device sees.

## Sub-features

- `today-view` shows today's heading (`Mardi 17 nov.`), your cards, and the other members' timeline.
- `today-tick` ticks your own chore, so the card shows `fait à HH:MM` and the count goes up.
- `today-untick` unticks it again, which removes the completion.
- `today-strip` browses another day of this week from the day strip, then returns to today.
- `today-persist` keeps the tick after a reload and shows it to another member.

## How to get to it (user POV)

- Open the app at `/`, or tap `Aujourd'hui` in the bottom dock.
- Tap the round check to the left of a card under `À toi ...`.
- Tap a day in the strip under the heading.

## Driving it with T3 preview

Preconditions:

- Baseline preconditions hold, signed in as `leo`.
- Today's `Vaisselle` is unticked, so the heading reads `À toi aujourd'hui · 1 sur 2`.

- **Before.** Wait for the page with `preview_wait_for` `text: "À toi aujourd'hui"`. Then `preview_snapshot` `save: true` and `H keep today-tick "<screenshotPath>" 1-before.png`. The tree shows `checkbox "Vaisselle"` unchecked and the card `Vaisselle 20:00 · Ta semaine, jour <n> sur 7`.
- **Tick.** Tap the check with `preview_act` `{action: "click", selector: "[role=\"checkbox\"][aria-label=\"Vaisselle\"]"}`. `preview_wait_for` `text: "2 sur 2"` succeeds, and the card's subline ends `· fait à HH:MM`.
- **After.** `preview_snapshot` `save: true`, then `H keep today-tick "<screenshotPath>" 2-after.png`. The tree shows `checkbox "Vaisselle" [checked]`.
- **Server row.** Run `H rows completions vaisselle:<today>`, with today as `YYYY-MM-DD` in the browser's zone. It prints one row whose `v.by` is Léo's id (`H doctor` and `run.json` list it) and whose `v.at` is the tap time. Save it with `> .cloudflare/verify/<run-id>/evidence/today-tick/3-server-row.json`.
- **Persist.** Reload with `preview_navigate` to the same target. `2 sur 2` is still shown.
- **Other member.** Pass the output of `H login laura` to `preview_evaluate`, then reload. The avatar link `Réglages` reads `La`. Under `Les autres`, the row reads `20:00 Vaisselle Léo · sa semaine fait HH:MM`, with the same time Léo saw. Sign back in with `H login leo` and reload before you continue.
- **Untick.** Tap the same checkbox again. `1 sur 2` returns. `H rows completions vaisselle:<today>` now shows `"v": null`.
- **Day strip, tomorrow.** Run `preview_act` `{action: "click", selector: "nav[aria-label=\"Jours de la semaine\"] button[aria-label$=\", aujourd'hui\"] + button"}`. The pressed day becomes tomorrow, and the section title becomes `À toi demain`. Under `Les autres`, the row reads `20:00 Vaisselle Laura · à la place de toi`, because the seed swapped tomorrow's Vaisselle to Laura.
- **Day strip, yesterday.** Click `nav[aria-label="Jours de la semaine"] button:has(+ button[aria-label$=", aujourd'hui"])`. The title reads `À toi hier · <done> sur <total>`, and the cards show yesterday's ticks with their `fait à` times. Click `button[aria-label$=", aujourd'hui"]` to return to today.

## Gotchas

- The checkbox is a Base UI `span[role="checkbox"]`. A hidden native `input` with `aria-hidden` sits next to it. Select by `[role="checkbox"][aria-label="<title>"]`, not `input`.
- A chore with several times has one check per slot, all with the same label. When one member has both `Nourrir le chat` slots on a day, select by card order (`ul.cards li:nth-child(n) [role="checkbox"]`), not by label alone.
- The UI updates from IndexedDB before the server answers. A ticked card is not proof of sync. `H rows` is.
- "Today" is the browser's local date. The seed computed its dates with Node's local zone on the same machine, so the two agree. The household's own zone (`America/Puerto_Rico`) only matters for nudges and reminders.
- Seeded completion times for today's `chat` come from the chore's slot time, so they can read later than the current clock. That is seed data, not a bug.
- The strip covers Monday to Sunday of this week. On a Monday there is no yesterday, and on a Sunday there is no tomorrow. Report that step as unreachable that day instead of picking another day.
- The seed leaves one occurrence yesterday undone on purpose. When it is Léo's, it is an unticked card under `À toi hier`. When it is someone else's, the row under `Les autres` ends `oublié`.
