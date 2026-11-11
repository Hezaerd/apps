# Cozycal v1 roadmap

Cozycal is a cozy study agenda for students, made for the iPad
and iPhone. V1 is done when they can plan a day, run study sessions, decorate their pages and trust
that both devices show the same thing.

## Decided

| Topic         | Decision                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------- |
| Home screen   | Today's plan                                                                             |
| Writing       | Typed text. Apple Pencil is for doodles on top of a page                                 |
| iPad          | A fixed-format paper page that they decorates                                             |
| iPhone        | A reflowed quick view (plan, timer, tasks) plus a zoomable picture of the decorated page |
| Decorating    | Stickers, washi tape, photos, colour themes, Pencil doodles. iPad only                   |
| Stickers      | An original starter set, plus importing any transparent image                            |
| Day sections  | Schedule, three priorities, to-do, mood, "proud of", gratitude, brain dump               |
| Extras        | Reminders and a read-only Apple Calendar feed                                            |
| Address       | A subdomain of a domain already owned, DNS on Cloudflare                                 |
| Language      | French, weeks start on Monday                                                            |
| Reading       | Lexend for text, Caveat for titles only, cream paper, no italics, no all-caps body text  |
| Test hardware | One iPhone. No iPad or Apple Pencil before they has the app                               |
| Not in v1     | Habit tracker, quarter page, handwriting as text entry, sharing, Android, dark mode      |

## Data shape

Everything is a row in a TanStack DB collection, stored on the device and synced through one
`Notebook` Durable Object. A page is addressed by a `pageId`: `day:2026-11-10`, `week:2026-W46` or
`month:2026-11`.

| Collection    | Holds                                                                            |
| ------------- | -------------------------------------------------------------------------------- |
| `subjects`    | Name and colour                                                                  |
| `blocks`      | A planned slot: date, start and end minute, subject, title, reminder on or off   |
| `sessions`    | Time actually studied: subject, optional block, started, ended, paused time      |
| `tasks`       | Date, title, done, priority slot (1 to 3, or none)                               |
| `dayNotes`    | One per date: mood, proud of, gratitude, brain dump                              |
| `decorations` | Sticker, washi or photo on a page: asset, position, scale, rotation, stack order |
| `strokes`     | One Pencil stroke on a page: points, colour, width. Append-only                  |
| `assets`      | An image: content hash, size, upload state. Bytes live in R2                     |
| `settings`    | Theme, fonts, visible hours                                                      |

Positions are stored in page units, not pixels, so a page looks the same at any size. Times are
local wall-clock values with no time zone.

## Milestones

Each one ends with a check on the real surface. Device checks marked **iPhone** need the owner.

1. **Paper day page, on-device only.** _Done._ Fixed-format page with schedule blocks, subjects,
   priorities, to-do, mood and journal; the iPhone quick view of the same day.
   Check: browser preview at iPad and iPhone sizes; data survives a reload.
2. **First deploy to the final address.** _Live on workers.dev; the iPhone check and the final domain are pending._ Custom domain, icons, splash, offline start.
   Check (**iPhone**): install to Home Screen, turn on airplane mode, relaunch, data still there.
3. **Study sessions.** _Done in the browser; the locked-phone check is pending._ Start a block, countdown, pause, "I'm done", sessions logged.
   Check (**iPhone**): lock the phone mid-session, unlock, timer is still right.
4. **Week and month pages.** _Done._ Same data zoomed out, hours per subject for the week.
5. **Login and sync.** _Done and deployed; two browser profiles stay in sync. The passkey check
   on a real iPhone is pending._ Passkey sign-up, one recovery code, live sync, offline edits
   merged later. The collections stay in IndexedDB; a sync engine beside them sends each changed
   row to one Durable Object per person, newest version of a row wins.
6. **Decorate.** _Done and deployed; touch gestures on a real iPad are unchecked._ Twenty starter
   stickers, their own imported images, washi tape, photos kept on the device then sent to R2,
   five colour themes, and on the iPhone a zoomable view of the decorated page.
7. **Reminders and calendar feed.** _Done and deployed; delivery to a real iPhone is unchecked._
   A notification five minutes before a block that asks for one, and when a session's planned time
   is up. Sent by their Durable Object with an alarm, so they arrive with the app closed. A secret
   address feeds their blocks to Apple Calendar.
8. **Pencil doodles.** _Done and deployed; never tried with a real Pencil._ Six inks, three
   widths, an eraser that removes whole strokes, undo.
9. **Ready for everyday use.** _Mostly done._ Settings (reading font, plain titles, visible hours), "move to
   today" for unfinished tasks, a copy of them data as a file. Left: the checks below, the final
   domain, and iOS splash screens.

## Checks only a person can do

All on a real iPhone, at the deployed address.

1. Add to Home Screen, then relaunch in airplane mode: the app opens and shows its data.
2. Create an account with the invitation code (in `.dev.vars`), then sign in from a second device.
3. Drag and resize a block with a finger without the page scrolling under it.
4. Start a session, lock the phone, unlock later: the countdown is still right.
5. Turn reminders on in Réglages: a welcome notification arrives. Plan a block ten minutes ahead
   with its reminder on: the notification arrives five minutes before, phone locked.
6. Create the calendar in Réglages and open it in Apple Calendar: the blocks show.
7. On a borrowed iPad: stickers move, resize and turn; the Pencil draws smoothly.

Passkeys, saved data and the Home Screen icon belong to one address. They should install the app
only once it is on its final domain, or they would have to start again.

Pencil is last on purpose: it cannot be tested on real hardware before launch, so it must be
able to ship a little later without holding the rest back.

## Still blurred: needs a decision

Defaults apply unless changed.

| Question                      | Default                                                           |
| ----------------------------- | ----------------------------------------------------------------- |
| Exact subdomain               | None yet. Needed before milestone 2                               |
| Visible hours on the schedule | 7 h to 22 h, changeable in settings                               |
| Timer style                   | Counts down to the end of the block; no Pomodoro cycles in v1     |
| Unfinished tasks              | Stay on their day; a "move to today" button, never automatic      |
| Which pages can be decorated  | Day, week and month                                               |
| Starting subjects             | None; they creates their own on first launch                         |
| Who has an account            | Only their. Each account keeps a recovery code                       |
| Calendar feed privacy         | A long secret address, since Apple Calendar cannot log in         |
| Reminder defaults             | Off; they turns them on per block                                  |
| Photo limits                  | Shrunk on the device to about 2000 px before upload               |
| Repository and deploys        | Private GitHub repository, deploys run by hand with `pnpm deploy` |

## Still blurred: needs an experiment

These are facts to observe, not choices. Each is settled inside the milestone named.

| Unknown                                                                              | Settled in |
| ------------------------------------------------------------------------------------ | ---------- |
| Does a fixed-format page stay readable when scaled, and how does the quick view map? | 1          |
| Can blocks be created, moved and resized by touch without fighting page scroll?      | 1          |
| Does the installed app start offline and keep its data on iOS?                       | 2          |
| Does the `cf` beta handle custom domains, R2, D1 and secrets end to end?             | 2, 5, 6    |
| Can a TanStack DB collection sync with a Durable Object over WebSocket, offline too? | 5          |
| Do passkeys work inside an installed iOS web app?                                    | 5          |
| Do pinch and rotate gestures on stickers work in Safari?                             | 6          |
| Can iPhone photos (HEIC) be shrunk in the browser before upload?                     | 6          |
| Does Web Push reach a locked iPhone, and how late?                                   | 7          |
| How often does Apple Calendar refresh a subscribed feed?                             | 7          |
| Is Pencil drawing smooth enough with pointer events? No hardware to test at first | 8          |

If the sync experiment fails, the fallback is a hand-written change log between IndexedDB and the
Durable Object, which leaves the collections and the UI unchanged.
