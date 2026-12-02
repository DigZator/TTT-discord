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

Rules/FAQ/alliance/jury text lives in `content/*.md` (edit, then Game State → Re-post rules).

## Players
`/join /status /move /attack /upgrade-range /heal /transfer /pass /vote /declare-world-peace /board /victory-board`, or the buttons on the dashboard in your room (Move, Attack, Transfer, Heal, Invest in Range, Pass, Render Map, Render Range). Eliminated players keep their room, get the Jury role and access to `#jury` and vote from the dashboard.

## Lifecycle
`Lobby → Scheduled → Briefing → Active ⇄ Paused → Ended → Archive → Lobby`
- **Start** (host): before 8 PM the game becomes **Scheduled** and `#announcements` says the map opens at 8 PM; at or after 8 PM the map opens immediately. Starting with fewer than 15 players asks for confirmation. New players cannot join once the game is scheduled.
- **Map release** (Scheduled → **Briefing**): tanks get random tiles (hidden until now), the board is posted, `#alliance-forum` opens, and every player's dashboard thread appears with its action buttons inactive. Everyone has 3 hearts, range 2 and 2 AP.
- **First 6 PM** after the map opens (Briefing → **Active**): dashboards go live. This first window grants **no AP** and has no jury tally. From the next 6 PM the normal daily cycle applies. (Start at 1 AM Tuesday → map opens 8 PM Tuesday → first window Wednesday 6 PM.)
- **Daily schedule** (defaults, all editable, see *Schedule*): window opens 6:00 PM, closes 8:00 PM · reminder 20 min before it opens and 10 min before it closes (killfeed) · jury tally 10 min before it opens (masterlogger) · at opening +1 AP (+1 more for tanks with 3+ jury votes) · at closing the inactivity penalty. The jury line in the killfeed is anonymous: *"The jury has spoken. At least one tank crossed the 3-vote mark and receives an extra AP. Others may have crossed it too…"*; it is silent when nobody earned the bonus. Reminders run in Briefing and Active, never while paused.
- **Pause** works from Scheduled, Briefing and Active. **The clock never stops**: on resume the state is re-evaluated against the current time. Example: paused at 6:30 PM and resumed at 9:00 PM means the window has closed, so no actions are possible; the 8:00 PM penalty that fell inside the pause is skipped (nobody could act), and reminders are skipped. AP grants and jury tallies that fell inside the pause are applied on resume. A map release or first window that fell inside the pause happens immediately. The World Peace timer does not run while paused.
- **End Game** stops the game (no points) but archives nothing. A game that finishes naturally is also left in *Ended*.
- **Archive Game** is the only thing that saves to `#game-results` (summary + JSON snapshot) and then resets for the next game. It only works on an ended game and aborts the reset if the save fails. *(The full archive pipeline is Step 6.)*
- **Reset Game** wipes without archiving. Reset also hides `#alliance-forum` again and deletes the dashboard threads.
- **Assign** is for returning players (re-grants room/jury access after they rejoin the server) and for adding a player in the lobby; **Replace** moves a tank to a different account (keeping its dashboard thread).
- **Remove** before the first window frees the slot completely; mid-game it eliminates the tank but keeps their room (and gives jury access).
- **Scheduled Ops** has *Release Map Now* (Scheduled) and *Open First Window Now* (Briefing) for dry runs and emergencies.

## Schedule and time zone
The time zone is `TZ` in `.env` (default **Asia/Kolkata**, +5:30). The **Schedule** button in `#main-control` edits: window opening time, window closing time, minutes of the two reminders, minutes before opening for the jury tally, and the map release time. Times are 24-hour `HH:MM`. Changes apply immediately, are announced, are logged, and survive resets; the rules/FAQ/jury text in the info channels is regenerated with the new times (they use `{{window}}`, `{{start}}`, `{{end}}`, `{{tally}}` placeholders in `content/*.md`). The window must start and end on the same day.

## Joining and identity (Step 3)
- `/join` gives the next free `#player-XX` room, the **Tank** role, and renames the room to the player's **Discord account username** (not their server nickname). Once a tank name is set the room becomes `#tankname-username`. Renames are queued and rate-limited (Discord allows 2 per 10 minutes per channel).
- Each room gets a pinned **profile card** (welcome message) with buttons: **Set tank name**, **Set display art**, **Remove art**. Your public name is the tank name (3–16 characters: letters, numbers, spaces and `. _ - '`; unique, case-insensitive). Until one is chosen the public name is the username. Names are **never locked**: they can change at any time, including mid-game. The public join announcement does not name the player.
- **Display art**: `/tank-art` (or the button) accepts PNG/JPEG/WebP up to 5 MB, crops to a centred square and scales to 128×128. It replaces the coloured circle on the board and appears on the dashboard. The processed image is stored as an attachment in `#masterlogger`; Notion keeps only the message id. Art is deleted when a player is removed before the first window and when a game is reset.
- When a slot is freed (Remove before the first window, Reset) the room is **wiped**, so the next player never sees the previous occupant's history. Replace keeps the room, thread and history.
- The host can set or reset any tank name and remove art from **Player Management**. Host views show the username next to the tank name.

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
    queries.js  status text, snapshots, targeting
  discord/                   the Discord layer; Server is assembled from feature mixins
    server.js  util.js  logging.js
    roles/      roles and channel permissions
    structure/  /setup-server, rules text, map release
    rooms/      player rooms, room names, profile card, dashboards
    board/      the live board message
    victory/    the Victory Board message (format.js is pure and unit-tested)
  host/                      host control panel: panel views, interaction handler, archive/reset
  art/                       tank display art
  render/                    board image rendering
  store/                     Notion persistence
test/                        engine tests (`npm test`)
```
Files stay small on purpose: each feature folder holds a few focused files, and the two big classes (`Engine`, `Server`) and `Host` are composed from them with `mixin()` (`src/engine/util.js`).

## Still open
The archive pipeline (Step 6), masterlogger formatting, flag-moderation rules.
