# Week and month views

The same planner data zoomed out. The view switch under every page title (`Jour`, `Semaine`, `Mois`) moves between a day, its ISO week (Monday first) and its month. Arrows page through each view, and every day cell links back to that day.

## Sub-features

- `view-switch` moves between day, week and month for the same anchor date.
- `view-page` pages days, weeks and months with the arrows.
- `view-today` returns to today from another day (`Revenir à aujourd'hui`).
- `week-grid` shows each day's blocks on an hour grid and links to the day.
- `week-summary` shows planned hours, per subject ("Cette semaine").
- `month-grid` shows each day's blocks and mood face and links to the day.

## How to get to it (user POV)

- `navigation "Vue"` on any page: `link "Jour"` (`/day/<date>`), `link "Semaine"` (`/week/<week>`), `link "Mois"` (`/month/<YYYY-MM>`), `link "Réglages"` (`/account`).
- Arrows: `Jour précédent` / `Jour suivant`, `Semaine précédente` / `Semaine suivante`, `Mois précédent` / `Mois suivant`.
- Day cells on week and month: links named `<long day>, <n> créneaux`, for example `mercredi 11 novembre, 1 créneaux`.
- Direct URLs. Invalid ones (`/day/2026-13-40`, `/week/foo`, `/month/2026-1`) show not-found.

## Driving it with T3 preview

Preconditions:

- Baseline state, `ipad-air` portrait.
- One block exists today (create it via [Day plan blocks](./day-plan.md): `Chapitre 4`, `Maths`, 9 h–10 h 30).

- **To week.** On `/day/<today>` click `link "Semaine"`. URL `/week/<week>`, and the link has `aria-current="page"`. Today's cell link reads `<long day>, 1 créneaux` and has class `is-today`. "Cette semaine" shows `Prévu : 1 h 30` and a `Maths` bar of `1 h 30`.
- **Page week.** Click `link "Semaine suivante"`. URL moves by one ISO week, and the summary shows `Prévu : 0 min` and `Rien de prévu cette semaine.`. Click `link "Semaine précédente"` to come back.
- **To month.** Click `link "Mois"`. URL `/month/<YYYY-MM>`. Today's cell lists `Chapitre 4`, and days outside the month have class `is-outside`.
- **Drill into a day.** Click today's cell link. URL `/day/<today>`, and the grid shows `Chapitre 4`.
- **Back to today.** Click `link "Jour suivant"` twice. The kicker shows `Revenir à aujourd'hui`; click it and the URL is `/day/<today>`.
- **Invalid URL.** `preview_navigate` to `/day/2026-13-40`. The not-found view shows instead of a day page.
- **Proof.** Save `calendar-views-week.png` and `calendar-views-month.png` with today's block visible.

## Gotchas

- Week ids are ISO weeks (`2026-W46`), so the first days of January can belong to the previous year's week.
- Cell labels say `créneaux` even for 1. Match the exact string.
- On iPhone the week and month pages are pictures of the paper page with zoom. Cell links are tiny; prefer iPad size for driving.
- Nothing on these views writes data. Proof is the screenshot plus the URL, and the block row from the day recipe.
