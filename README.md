# Tank Turn Tactics Discord Bot (Node.js + Notion)

## Setup
1. **Discord app**: create it, add a bot, copy the token (`DISCORD_TOKEN`) and Application ID (`CLIENT_ID`). Put your server's ID in `GUILD_ID`.
2. **Notion**: create an integration (`NOTION_TOKEN`), make an empty page, share it with the integration, put its ID in `NOTION_PARENT_PAGE_ID`.
3. `cp .env.example .env`, fill it in, then:
   ```
   npm install
   npm run setup-notion      # creates the 5 databases; paste the printed NOTION_DB_* lines into .env
   npm run migrate-notion    # existing databases only: adds TankName, Username, ArtMessageId (safe to re-run)
   node check.js             # verifies every credential
   npm start                 # prints the exact invite URL on startup
   ```
4. In the Developer Portal → Bot, enable the **Server Members Intent**. Invite the bot (the startup URL requests Administrator, which it needs to give the Host role Administrator). Then drag the bot's role **above** Host, Tank, Jury and Spectator in Server Settings → Roles and run **`/setup-server`**: it creates the roles, channels and rooms, makes you the Host, and gives every other member the Spectator role.
5. Players run **`/join`**: they get the next free `#player-XX` room automatically. The host presses **Start Game** in `#main-control` (a confirmation is needed with fewer than 15 players). See *Lifecycle* for what happens next.
6. `npm test` runs the engine lifecycle tests (no Discord or Notion needed).

Keep the bot running under a supervisor (pm2, systemd or Docker with restart) so it survives crashes. On boot it resumes from Notion and quietly re-creates any channel that was deleted.

## Server layout
INFORMATION `#rules` `#game-rules` `#faq` `#announcements` `#victory-board`
BATTLEFIELD: `#board-state` `#killfeed` `#world-forum` `#alliance-forum #jury`
PLAYER ROOMS: `#player-01…15`
HOST OPERATIONS: `#main-control #masterlogger`
ARCHIVE: `#game-results`

Rules/FAQ/alliance/jury text lives in `content/*.md` (edit, then Game State → Re-post rules; this deletes and re-posts the bot's messages in those channels, so it asks for a typed `CONFIRM`).

## Players
`/join /status /move /attack /upgrade-range /heal /transfer /pass /vote /declare-world-peace /board /victory-board`, or the buttons on the dashboard in your room (Move, Attack, Transfer, Heal, Invest in Range, Pass, Render Map, Render Range). Eliminated players keep their room, get the Jury role and access to `#jury` and vote from the dashboard.

## Lifecycle
`Lobby → Scheduled → Briefing → Active ⇄ Paused → Ended → Archive → Lobby`
- **Start** (host): before 8 PM the game becomes **Scheduled** and `#announcements` says the map opens at 8 PM; at or after 8 PM the map opens immediately. Starting with fewer players than expected (the host's *expected players* setting, else the maximum of 15) asks for confirmation; fewer than the minimum (default 6) is refused. New players cannot join once the game is scheduled.
- **Map release** (Scheduled → **Briefing**): tanks get random tiles (hidden until now), the board is posted, `#alliance-forum` opens, and every player's dashboard thread appears with its action buttons inactive. Everyone has 3 hearts, range 2 and 2 AP.
- **First 6 PM** after the map opens (Briefing → **Active**): dashboards go live. This first window grants **no AP** and has no jury tally. From the next 6 PM the normal daily cycle applies. (Start at 1 AM Tuesday → map opens 8 PM Tuesday → first window Wednesday 6 PM.)
- **Daily schedule** (defaults, all editable, see *Schedule*): window opens 6:00 PM, closes 8:00 PM · reminder 20 min before it opens and 10 min before it closes (killfeed) · jury tally 10 min before it opens (masterlogger) · jury reminder 15 min before the tally (`#jury`, pings only the jurors who have not voted yet; silent if everyone has) · at opening +1 AP (plus **1 bonus AP for every complete group of 3 jury votes**, no cap) · at closing the inactivity penalty. The jury line in the killfeed is anonymous: *"The jury has spoken. At least one tank earned bonus AP… Others may have too: the jury doesn't say who or how much."*; it is silent when nobody earned the bonus. Reminders run in Briefing and Active, never while paused.
- **Pause** works from Scheduled, Briefing and Active. **The clock never stops**: on resume the state is re-evaluated against the current time. Example: paused at 6:30 PM and resumed at 9:00 PM means the window has closed, so no actions are possible; the 8:00 PM penalty that fell inside the pause is skipped (nobody could act), and reminders are skipped. AP grants and jury tallies that fell inside the pause are applied on resume. A map release or first window that fell inside the pause happens immediately. The World Peace timer does not run while paused.
- **End Game** stops the game (no points) but archives nothing. A game that finishes naturally is also left in *Ended*.
- **Archive Game** is manual: nothing is archived or reset automatically. It is the only thing that saves to `#game-results` (summary + JSON snapshot) and then resets for the next game. It only works on an ended game and aborts the reset if the save fails. *(The full archive pipeline is Step 6.)*
- **Reset Game** wipes without archiving. Reset also hides `#alliance-forum` again and deletes the dashboard threads.
- **Assign** is for returning players (re-grants room/jury access after they rejoin the server) and for adding a player in the lobby; **Replace** moves a tank to a different account (keeping its dashboard thread).
- **Remove** before the first window frees the slot completely; mid-game it eliminates the tank but keeps their room (and gives jury access).
- **Scheduled Ops** has *Release Map Now* (Scheduled) and *Open First Window Now* (Briefing) for dry runs and emergencies.

## Settings, grid and the host panel
Before the game starts the panel shows **players joined**, the number of **server members** (not host, not bots), the **current grid size** with the **recommended** size, and the host's **expected players** if set. **Settings** (lobby only) edits three values:
- **Minimum players to start** (default `MIN_PLAYERS`, 6).
- **Grid size** 8–16, or empty for automatic. Automatic uses the real player count at start: `side = clamp(ceil(sqrt(17 × players)), 10, 16)` (6 players → 11×11, 10 → 14×14, 15 → 16×16). The grid is fixed for the whole game when it starts, and the rulebook text, board images, spawning, movement and host edits all follow it.
- **Expected players** (optional): drives the recommendation and the "start anyway?" confirmation.
Settings and the schedule survive a reset.

## Event log, private history, backups and replay
**Event log** (the foundation). Every state change is recorded as an ordered event. The format is **schema version 2**, defined in [`schema/event.v2.json`](schema/event.v2.json) with a generated reference in [`schema/EVENTS.md`](schema/EVENTS.md) (regenerate with `node tools/gen-event-docs.mjs` after editing the schema). Every event is validated when it is written: the test suite throws on an invalid event, production logs a warning and keeps the event.

- **Order.** `seq` is gapless per game and is the only ordering key; replay and reconstruction sort by it alone. Every command runs under the engine lock, so commands are processed one at a time and there is never a tie to break. `ts` is strictly increasing (each event takes the later of now and the previous `ts` + 1 ms), so every event has its own timestamp; it is for display and audit.
- **Commands.** All events caused by one user command share `cmd`; `recv_ts` is when the command arrived, before it waited for the lock, and `actor` is who sent it. The command's summary or failure event carries `input` and `outcome` (`ok` / `fail`). A move of N tiles records N `move.step` events (own `seq` and `ts`, `step` 1 to N, each with its own AP and position change) followed by one `action.move` summary.
- **Deltas.** `changes` lists exactly which tank fields changed to which new values (`[{uid, set}]`, `added`, `removed`) and `state` the changed game-state fields; both are computed by diffing live values, so no change can be forgotten. Failed attempts are logged as `action.fail` and change nothing.
- **Idempotency.** Scheduled effects carry a `key` (`daily:2026-12-09`) and are never applied twice, which makes restarts and restores safe.
- **Types** (41; see the reference): `game.*`, `schedule.change`, `settings.change`, `player.*`, `name.change`, `action.*`, `move.step`, `vote.cast`, `jury.round`, `jury.tally`, `jury.remind`, `ap.daily`, `penalty`, `eliminate`, `peace.*`, `admin.*`, `sys.delta`, and the operational types **`role.change`, `art.upload`, `art.remove`, `sched.run`** (every scheduled operation with its result; a failure is recorded and does not stop the others), **`bot.error`, `bot.recover`, `archive.step`**. `jury.round` records, each round, every eligible juror, how each voted (or that they did not) and votes that did not count because the tank they named was no longer alive at the tally.
- **Older logs.** Version 1 events are still read (they lack the command fields only).

Storage: a local append-only file (`EVENT_LOG_DIR`, default `data/events-current.jsonl`, written synchronously) plus one row per event in the Notion **Events** database (`NOTION_DB_EVENTS`; run `npm run migrate-notion` with `NOTION_PARENT_PAGE_ID` set to create it). After an unclean stop the complete log corrects anything Notion had not received yet (reported in `#masterlogger` as RECOVERY). Reset archives the old log and starts a new one.
`#masterlogger` still receives the readable audit stream (actions, failures, votes, host actions, scheduled events, errors).

**Private history.** Each tank gets its own history posted into its **player room**: its actions and outcomes, AP received, penalties, jury bonus, results. Who attacked whom stays private; the target only learns it lost a heart, unless the attack eliminates it (eliminations are public). Nobody sees another tank's hearts, AP, range or jury totals. The host can open any tank's full history (Player Management → **History**).

**Backups.** The bot posts a JSON snapshot (tanks, positions, hearts, AP, range, state and schedule, votes, victory-board rows, the full event log) to a thread **💾 backups** in `#masterlogger`: every `BACKUP_INTERVAL_HOURS` (6), at start, map release, first window, pause/resume and game end, after host value edits, on **Game State → Backup now** and with `npm run backup` (reads Notion directly; use it before migrations or maintenance). Retention: everything from the last 48 hours, then one per day for 30 days.
**Restore.** Stop the bot, download the snapshot from the thread, then:
1. `npm run restore -- backup.json` is a dry run: record counts, positions, relations, event-log gaps, and a reconciliation of the snapshot against the event log.
2. If events newer than the backup exist (intact `data/` file or Events database): add `--events notion` (or `--events path/to/events.jsonl`). They are applied on top, which sets the recovery point to the last applied event.
3. `npm run restore -- backup.json --apply --yes [--with-scores] [--no-events]` writes it into Notion (live players, votes and events are archived first; the Victory Board is only touched with `--with-scores`, and existing rows are kept).
4. Start the bot, check `/Monitoring`, the board and a few dashboards, then Resume. Scheduled effects already in the log are not repeated.
**Test the procedure** on a throwaway Notion workspace before the first live game and again after any schema change.

**Replay** (host). The panel's **Replay** button (or `/replay`, optionally with an archive/backup file attached) steps through a game day by day and event by event: the event text, every tank's state and the board at that moment. It is read-only and built only from recorded deltas; missing event numbers are shown as gaps, never filled in.

## Schedule and time zone
The time zone is `TZ` in `.env` (default **Asia/Kolkata**, +5:30). The **Schedule** button in `#main-control` edits: window opening time, window closing time, minutes of the reminders (`20, 10, 15` = before it opens, before it closes, before voting closes; the third number is optional and `0` turns the jury reminder off), minutes before opening for the jury tally, and the map release time. Times are 24-hour `HH:MM`. Changes apply immediately, are announced, are logged, and survive resets; the rules/FAQ/jury text in the info channels is regenerated with the new times (they use `{{window}}`, `{{start}}`, `{{end}}`, `{{tally}}` placeholders in `content/*.md`). The window must start and end on the same day.

## Joining and identity (Step 3)
- `/join` gives the next free `#player-XX` room, the **Tank** role, and renames the room to the player's **Discord account username** (not their server nickname). Once a tank name is set the room becomes `#tankname-username`. Renames are queued and rate-limited (Discord allows 2 per 10 minutes per channel).
- Each room gets a pinned **profile card** (welcome message) with buttons: **Set tank name**, **Set display art**, **Remove art**. Your public name is the tank name (3–16 characters: letters, numbers, spaces and `. _ - '`; unique, case-insensitive). Until one is chosen the public name is the username. Names are **never locked**: they can change at any time, including mid-game. The public join announcement does not name the player.
- **Display art**: `/tank-art` (or the button) accepts PNG/JPEG/WebP up to 5 MB, crops to a centred square and scales to 128×128. It replaces the colour disc on the board (the tank keeps a border in its colour) and appears on the dashboard. The processed image is stored as an attachment in `#masterlogger`; Notion keeps only the message id. Art is deleted when a player is removed before the first window and when a game is reset.
- When a slot is freed (Remove before the first window, Reset) the room is **wiped**, so the next player never sees the previous occupant's history. Replace keeps the room, thread and history.
- The host can set or reset any tank name and remove art from **Player Management**. 

**Public identity.** The tank name, tank colour and Discord account name are public. The join announcement shows them, and a **tank identity message** in `#killfeed` (a legend image plus a text list: colour or art, tank name, @account) is posted at map release and again after any change of name, art, account or board theme. Changes are batched: the message goes out after 3 quiet minutes (10 at most after the first change), and the pending change survives a restart.

**Tank colours.** Each room slot has a fixed colour: White, Light Gray, Gray, Black, Brown, Red, Orange, Yellow, Lime, Green, Cyan, Light Blue, Blue, Purple, Magenta, Pink (Pink only if the player cap is 16). A tank keeps its slot's colour for the whole game; nothing is reshuffled when players leave. Every tank is drawn with a border in its colour (art or plain) and a thin dark + light outline so Black and White stay visible. Your range is shaded in your own colour; tanks inside it get a dashed ring and you get a solid ring. The dashboard stripe and the room's profile card use the tank colour.

**Board themes.** Three backgrounds: Navy (default), Charcoal, Parchment. The host sets the public board's theme (Game State → theme select; `BOARD_THEME` in `.env` sets the default). Each player can choose their own theme for their private maps (`/board`, Render Map, Render Range) from a select on their profile card. `node tools/colour-sheet.mjs out.png` renders all 16 colours on every theme.

**Initialise / Repair.** In the **lobby** (before a game, or after an archive or reset) `/setup-server` and Initialise do the full setup: recreate anything missing, re-apply permissions, re-post the rules text and dashboards. While a game is **scheduled, in briefing, active or ended**, and on every bot start, they only **repair**: recreate missing roles, categories, channels, player rooms and dashboard threads. Nothing is deleted or re-posted, and permissions on existing channels are not touched (one exception: if a *role* had to be recreated, permissions on existing channels are re-applied, because the old role's overwrites vanish with it). A recreated, empty channel still gets its rules text.

**Recap.** When a game ends the bot posts a public recap in `#announcements` once: result, final standings, kill order, and who voted for whom in every round (jury votes stay hidden until then). It uses tank names only, no Discord IDs or host flags. The JSON snapshot stays host-only.

## Roles
| Role | Who |
|---|---|
| **Host** | Runs the game (Administrator). Hand over by transferring server ownership; the playing account must hold neither ownership nor Administrator |
| **Bots** | Created empty for future bots |
| **Tank** | Living players |
| **Jury** | Eliminated players (keep their room) |
| **Spectator** | Everyone else: read-only board, killfeed, world-forum and info channels |

Roles follow game state automatically (join → Tank, eliminated → Jury, revive → Tank, replace/reset → Spectator). `#alliance-forum` stays hidden to everyone but the Host until the map is released. `#game-results` is Host-only for now (it may be opened to everyone later).

## Behaviour notes
- **Board-state** (one persistent message in the board channel) has display modes: a placeholder in *Lobby* and *Scheduled* (no positions exist before the map release); a *Briefing* banner with the first-window time; in *Active*, a banner showing whether the operation window is open or closed. It repaints after every successful action, and at least every 10 minutes during the window and every 6 hours outside it (`BOARD_IDLE_HOURS`, 1–6, default 6). Killfeed events show on it for **1 minute**, then it returns to the clean view. While *Paused* it shows a Paused banner; when *Ended* it keeps the **final board**.
- **Killfeed** is append-only; **announcements** carry window open/close, start, pause/resume and results.
- **Masterlogger** records actions, failures, views, jury votes/tallies, scheduled events, host actions (who, when, why, before/after), automatic actions and errors.
- **Alliance threads** can be read by the host role (and admins).

## Scoring (constants in `src/engine/constants.js`, rules in `src/engine/scoring/points.js`)
| Outcome | Points |
|---|---|
| **Solo winner** (last tank standing, including when the penalty leaves one tank) | Placement points only: 1st 100, 2nd 50, 3rd 25, 4th 12, 5th 6, 6th 3, 7th 1, then 0. No separate Victory Points |
| **World Peace holds** (72 h without a successful attack) | The survivors split the 60-point pool equally (2 survivors: 30 each, 3: 20 each). **No placement points for anyone**, including players eliminated earlier |
| **Collective loss** (the inactivity penalty eliminates every remaining tank) | No points to anyone |
| **Tanks eliminated together** by the penalty | They share the best rank of their group |

A successful attack rejects pending peace; penalty eliminations do not cancel it. Row 1 is at the top; "up" decreases the row number.

## Victory Board (Step 5)
`#victory-board` (read-only for everyone but the Host) holds **one message, edited in place**, listing every player's cumulative points across games: rank (ties share a rank), tank name, total, and the victory / placement split and games played. It is repainted when a game's scores have been saved to Notion (never before, so it cannot show stale data), on `/setup-server` and on boot. If the message or channel is deleted it is re-created. `/victory-board` shows the same embed privately. Resets and archives keep the board. The layout is intentionally plain and lives in `src/discord/victory/format.js`; it gets reworked after the first game. A host-ended game awards no points, so the board does not change.

## Project layout
```
src/
  index.js                   wiring and startup
  commands/                  slash command definitions + the interaction router
  engine/                    game rules (no Discord code); the Engine class is assembled from feature mixins
    index.js  constants.js  state.js  time.js  util.js
    schedule/   clock helpers, window/reminder times, editable schedule
    lifecycle/  start / map release / activation / end, pause + resume, the scheduler tick and daily events
    play/       player actions, World Peace and jury votes
    players/    roster (join, tank names, replace, remove) and host edits
    scoring/    eliminations, game end, pure point rules (points.js)
    settings.js events.js schema.js describe.js   host settings + grid rules, the event log, event validation, event text (host audit / private history)
    queries.js  status text, snapshots, targeting
  discord/                   the Discord layer; Server is assembled from feature mixins
    server.js  util.js  logging.js
    roles/      roles and channel permissions
    structure/  /setup-server, rules text, map release
    rooms/      player rooms, room names, profile card, dashboards, tank colours and themes
    identity.js recap.js   killfeed identity message (batched) and the end-of-game recap poster
    board/      the live board message
    victory/    the Victory Board message (format.js is pure and unit-tested)
  host/                      host control panel: panel views, interaction handler, archive/reset, replay viewer
  replay/                    pure event reducer (replay, backup verification, restore)
  backup/                    snapshot building, verification and tail recovery
  art/                       tank display art
  render/                    board image rendering (board.js: tanks, themes, range; legend.js: identity legend)
  store/                     Notion persistence + local event file
schema/                      event schema (event.v2.json is the source of truth; EVENTS.md is generated from it)
tools/                       colour-sheet.mjs, gen-event-docs.mjs
backup.js  restore.js        command line backup and restore (`npm run backup`, `npm run restore`)
test/                        engine tests (`npm test`)
```
Files stay small on purpose: each feature folder holds a few focused files, and the two big classes (`Engine`, `Server`) and `Host` are composed from them with `mixin()` (`src/engine/util.js`).

## Still open
Flag-moderation rules. Decided in the addendum but still manual by design: archiving and resetting (the host does both).
