# Tank Turn Tactics Discord Bot: Consolidated Plan

This merges every decision so far, including your latest answers. Nothing has been built from this version yet. The last section lists the few items I still need confirmed.

## 1. Overview

The bot (Node.js with discord.js) runs the full Tank Turn Tactics rulebook, with Notion as the database. It is a hosted game: one trusted person holds the Host role and runs it. There is no hostless mode, so the earlier auto-start and auto-archive code is removed.

- **Game rules:** unchanged (16×16 grid, 15 players, AP, range, jury, World Peace), except the start-AP and scoring changes in sections 6 and 9.
- **Public identity:** each tank's name is its public identity on the board and killfeed. Discord usernames are public too (join announcement, killfeed identity message); see the update at the end.

## 2. Roles and permissions

| Role | Purpose | Access |
|---|---|---|
| **Host** | Runs the game | Administrator permission |
| **Bots** | Other bots added later | Created empty; their permissions are managed as bots are added |
| **Tank** | Living players | Chat in world-forum; create and speak in private alliance threads (once the map opens); own room |
| **Jury** | Eliminated players | Everything Tank has, plus the jury channel |
| **Spectator** | Everyone else | Read-only world-forum, board-state, killfeed, and the info channels; no alliance forum, no jury |

**Role transitions**
- **Lobby:** everyone except Host and bots receives Spectator.
- **`/join`:** Spectator becomes Tank.
- **Elimination or host removal:** Tank becomes Jury, and the player keeps their room.
- **Revive:** Jury becomes Tank.
- **Replace:** the old account becomes Spectator and the new account takes the tank's role.
- **Archive/reset:** Tank and Jury both become Spectator.

**Technical requirements**
- Enable the **Server Members privileged intent** in the Developer Portal. The bot needs it to assign Spectator to new members and to run a one-time sweep of existing members.
- The bot's own role must sit above Host, Tank, Jury and Spectator in the role list.
- Role-based permissions replace the per-user jury overwrites used so far.

**Host handover** (when you want to play): transfer server ownership to the trusted account. They take the Host role. Your account then loses the Host role and any administrator rights.

## 3. Server layout and channel access

| Category | Channels |
|---|---|
| **INFORMATION** | `#rules`, `#game-rules`, `#faq`, `#announcements`, `#victory-board` (new) |
| **BATTLEFIELD** | `#board-state`, `#killfeed`, `#world-forum`, `#alliance-forum`, `#jury` |
| **PLAYER ROOMS** | 15 private rooms, each with a dashboard thread (created at map release) |
| **HOST OPERATIONS** | `#main-control`, `#masterlogger` |
| **ARCHIVE** | `#game-results` (the archive channel) |

| Channel | Host | Tank | Jury | Spectator |
|---|---|---|---|---|
| rules, game-rules, announcements, victory-board | full | read | read | read |
| faq | full | read/write | read/write | read |
| board-state, killfeed | full | read | read | read |
| world-forum | full | chat | chat | read-only |
| alliance-forum | full | private threads after map release | same | none |
| jury | full | none | chat | none |
| own player room | full | owner only | owner only | none |
| main-control, masterlogger | full | none | none | none |
| game-results | full | decided later | decided later | decided later |

`#alliance-forum` is hidden from everyone but the Host until the map is released. Alliance threads are private to their members, but the Host and bot can read them.

## 4. Lifecycle

`Lobby → Scheduled → Briefing → Active ⇄ Paused → Ended → Archived → Lobby`

**Lobby**
- Players run `/join`. The bot gives them the Tank role and the next free room in line, renames that room to the player's username, and posts a welcome message. The welcome message explains the room's purpose and that a dashboard thread will appear soon.
- A profile card in the room has buttons to set the tank name and display art. These are the Q2 default.

**Start command (host)**
- The host can start with fewer than 15 players after a confirmation.
- **Before 8 PM:** the state becomes Scheduled, and #announcements says the map and alliance forum open at 8 PM.
- **At or after 8 PM:** the map opens immediately and #announcements says so.

**Map release (Scheduled becomes Briefing)**
- **Spawning:** tanks get random spawn tiles at this moment, so positions stay hidden until the map is posted.
- **Board and alliance forum:** the map is posted and the alliance forum opens, with a short instruction message in it.
- **Dashboards:** each player's dashboard thread appears with its buttons inactive.
- **Starting values:** each tank has 3 hearts, range 2, and 2 AP.

**Active**
- This begins at the first 6 PM after the map opens, when the dashboards activate.
- That first 6 PM grants no AP (you confirmed: "no more no less").
- From the next 6 PM on, the normal daily cycle applies.

**Paused**
- The host can pause from any pre-active or active state. Dashboards go inactive and all schedules freeze, including the 8 PM map release and the first window.
- On resume, the host chooses to shift the schedule by the pause length (the default) or to skip events missed during the pause.

**Ended**
- This happens on a solo winner, World Peace holding, or a collective loss.
- The bot announces the winners with a rank chart, updates the Victory Board, and shows the host an Archive button.

## 5. Onboarding details (tank name and display art)

**Tank name**
- It must be 3–16 characters, unique, and sanitised.
- Once set, the room is renamed `#tankname-username`.
- It can be changed until the map opens, then it locks. If a player never sets one, it defaults to their username.
- The host can override any name.
- Discord allows only about 2 channel renames per 10 minutes, so renames are queued.

**Display art**
- **Upload method:** players upload with a `/tank-art` command with an image attachment. I'll switch to a file-upload modal on the profile card if this discord.js version supports it.
- **Processing:** the bot validates the file (PNG/JPG/WebP, size-limited), center-crops it to about 128×128, and posts its own copy in `#masterlogger`.
- **Retrieval:** it saves the logged message's ID in Notion. Discord image links are signed and expire, so the bot re-reads the message for a fresh link and caches the decoded image in memory. Nothing is stored on disk.
- **Where it appears:** it replaces the coloured circle on the board and range renders, and appears on the dashboard. Without art, the circle stays.
- **Edits and cleanup:** art can be changed at any time before the game ends, and the host can remove it. All art copies are deleted at archive time, since they're no longer needed.

## 6. Daily schedule (game clock, host time zone)

| Time | Event | Posts to |
|---|---|---|
| 5:40 PM | "Operation window opens in 20 minutes" | killfeed |
| 5:50 PM | Jury votes counted | masterlogger |
| 6:00 PM | +1 AP per tank (+1 bonus for tanks with 3 or more jury votes); window opens; a new voting round opens | announcements, plus a killfeed line "Jury AP has been granted" (no names, no counts) |
| 7:50 PM | "Operation window closes in 10 minutes" | killfeed |
| 8:00 PM | Window closes; inactivity penalty applied | announcements; eliminations to killfeed |

- The first 6 PM only activates the game: no AP, no jury tally.
- Reminders only fire in the Briefing and Active states, and never while paused.

## 7. Active play

- **Commands:** `/join`, `/status`, `/move` (with amount), `/attack`, `/upgrade-range`, `/heal`, `/transfer`, `/pass`, `/vote`, `/declare-world-peace`, `/board`, `/victory-board`, plus `/tank-art`.
- **Targeting:** `/attack` and `/transfer` suggest only the tanks within your range.
- **Dashboard:**
  - **Information shown:** hearts, AP, range, range invested, position, active status, window status, and World Peace status.
  - **Buttons:** Move (one tile per press), Attack, Transfer, Heal, Invest in Range, Pass, Render Map, Render Range.
  - **Placement:** it is edited in place and kept as the newest message in the thread.
  - **Eliminated players:** they see a jury vote dropdown instead of the action buttons.
- **Input timing:** all actions are processed immediately, in the order received, inside the 6–8 PM window only.

## 8. Board-state, killfeed and announcements

**Board-state** (one persistent message)
- **During the operation window:** it updates after every action, or every 10 minutes, whichever comes first.
- **Outside the window ("idle"):** it refreshes every 6 hours.
- **Killfeed events:** they show on the board for 1 minute, then it returns to the clean view.
- **State banners:** it shows a placeholder in Lobby and Scheduled, a "Paused" banner when paused, and the final board when Ended.

**Killfeed** is append-only and public. It carries:
- eliminations
- World Peace declared and rejected
- jury AP granted (no names)
- the two window reminders

**Announcements** carry:
- game start and map release
- window open and close
- pause and resume
- final results

## 9. Scoring (final)

Placement points by rank (solo outcome only): 1st 100, 2nd 50, 3rd 25, 4th 12, 5th 6, 6th 3, 7th 1, then 0.

| Outcome | Points |
|---|---|
| **Solo winner** | Placement points only: 100. There are no separate Victory Points |
| **World Peace holds** | Survivors split the 60-point pool equally (2 survivors get 30 each, 3 get 20 each). Nobody gets placement points, including players eliminated earlier |
| **Collective loss** | The inactivity penalty wipes out every remaining tank. No points to anyone |
| **Simultaneous elimination** | Option A: the only case that counts is the penalty eliminating every remaining tank (a collective loss). Otherwise, tanks the penalty eliminates together share the best rank of their group |

- **No new per-player flag:** peace points are decided by who is alive when peace holds.
- **How "during peace" is determined:** the bot stores the elimination count at the moment peace is declared. Anyone eliminated after that count, when peace holds, scores 0. If peace is rejected, nothing changes.
- **Peace rules unchanged:** a successful attack rejects the peace, and penalty eliminations don't cancel it. If the penalty leaves only one tank, that tank wins solo.

## 10. Victory Board

- `#victory-board` holds one auto-updated message listing every player with their cumulative points across games. `/victory-board` shows the same data.
- The layout will be reworked in detail after the first game.

## 11. Archive and reset

The Archive button only appears after a game has ended.

1. **Lock** the game channels to read-only.
2. **Copy transcripts** of each source into public threads inside `#game-results`. The sources are world-forum, killfeed, announcements, jury, every alliance thread, every player room, and masterlogger. Small attachments are re-uploaded, and larger ones are listed by name.
3. **Add a summary thread** with the results and a JSON snapshot.
4. **Verify** the copied message counts against the sources.
5. **Clear the originals only after verification.** Messages older than 14 days can't be bulk-deleted, so I'll clone and delete channels instead of deleting messages one by one. Channel IDs are remapped in the database.
6. **Reset the server:**
   - The rooms return to `player-XX`, and their dashboard threads and alliance threads are removed.
   - Tank and Jury roles become Spectator.
   - The board and game state reset to Lobby.
   - The Victory Board, rules and FAQ content, and `#game-results` stay.
   - Art copies in masterlogger are deleted, not archived.
7. **Failure handling:** it runs as a resumable background job with progress saved in Notion. A failure before step 5 deletes nothing.

Visibility of `#game-results` is decided later. Until then I'd make it Host-only, because archived rooms and alliance threads contain private conversations. A **Reset Game** button that doesn't archive stays available for emergencies.

## 12. Host operations (`#main-control`)

- **Lifecycle:** Initialise, Start (with a confirmation if fewer than 15 players), Pause, Resume, End, Archive, Reset.
- **Player management:**
  - **Add and move players:** Assign (for returning players or adding to an empty slot), Replace (move a tank to a different account).
  - **Moderation:** Remove, Flag, Eliminate, Revive, and an override for tank name and art.
  - **Inspection:** View Players, Details.
  - **Editing:** Modify hearts, AP, range investment and position.
- **Scheduled operations:** manually trigger AP allocation, the jury tally and the inactivity check, inspect the World Peace timer, and force a board refresh.
- **Monitoring:**
  - **Game status:** living and eliminated counts, game day, and pending events.
  - **Peace and jury:** World Peace status and jury voting progress.
  - **Activity:** recent actions, successes and failures.
  - **Bot health:** connectivity, uptime and the Notion queue.
- **Safeguards:** destructive actions need a reason and typing CONFIRM, and every host action is logged with the host's ID, time, reason and before/after values.
- **Silent corrections:** these are allowed, and the affected player doesn't have to be notified.

## 13. Masterlogger

It is private to the Host and logs everything, public and private:
- successful actions and failed commands with reasons
- AP transfers and private actions
- jury votes and tallies
- scheduled events
- host interventions with before/after values
- role changes, renames and art uploads
- lifecycle transitions and archive progress
- bot errors

It also hosts the display-art copies until the game is archived.

## 14. Data and migration

- **Notion migration:** the Players database gains TankName, Username and ArtMessageId. A small migration script adds them to the existing database.
- **Game state:** it gains the lifecycle state, the map-open and activation times, and the elimination count recorded at peace declaration.
- **Infrastructure record:** it stores the new role IDs, the victory-board message, and the archive job progress.
- **Existing code affected:**
  - the engine (states, scoring, first-6-PM rule, reminders)
  - the Discord layer (roles, rooms, alliance, board modes)
  - the host panel
  - a new archive module and a new art module

## 15. Build order

1. Notion migration, roles, role-based permissions, and removal of hostless mode.
2. Lifecycle states, the start sequence, scheduled map release, and the first-6-PM activation.
3. Join flow: room renaming, welcome message, tank name, display art.
4. Scoring changes, killfeed reminders, board modes, and the jury announcement.
5. Victory Board channel.
6. Archive pipeline.
7. A dry run with the host plus test accounts, then the first real game.

## 16. Risks

- **Rate limits:** channel renames (about 2 per 10 minutes), role changes, and large archive jobs.
- **Role order:** the bot's role must sit above the game roles, or it can't assign them.
- **Private threads:** I'll test that the bot can read private alliance threads for archiving, and add a fallback if it can't.
- **Expiring image links:** the bot re-reads logged messages for fresh links, as above.
- **Host and owner visibility:** the Discord owner and anyone with Administrator see every channel, so the playing account must hold neither.

## 18. Progress
- Steps 1–4 done: migration/roles, lifecycle + editable schedule + real-clock resume (Asia/Kolkata), join flow/tank names/art, scoring (peace: survivors split 60, no placement points), board modes and banners, killfeed reminders, anonymous jury line. The code was reorganised into feature folders (see README, *Project layout*). Step 5 done: `#victory-board` channel with one auto-updated embed (repainted after score writes land, on setup and on boot) and `/victory-board` sharing the same formatter. Next: Step 6 (Archive pipeline).

## 17. Decisions (confirmed)

1. **Activation timing:** the first 6 PM *after the map opens*. A game started at 1 AM is Scheduled until 8 PM, so its first window is the next day's 6 PM.
2. **World Peace scoring:** only the surviving tanks at the top receive points (the 60-point Victory pool, split equally). **No placement points for anyone** when peace holds, including players eliminated earlier. *(Applies in Step 4; the engine still has the old placement rule.)*
3. **`#game-results`:** can be open to everyone eventually; Host-only until the archive pipeline (Step 6) is in place.
4. **Jury AP line (killfeed):** "Jury has voted to grant an extra AP to Tank." No names, no counts; silent when nobody earned it.
6. **Resume:** the clock never stops; after a pause the state follows the real time (a window that passed while paused stays closed; the penalty that fell in the pause is skipped).
7. **Schedule:** window start/end, both reminders, the tally lead time and the map release time are host-editable; time zone defaults to Asia/Kolkata.
8. **Username** means the Discord account name (handle), not the server nickname.
5. **Tank names do not lock.** They stay editable (Step 3), while art is also editable.

## Update: colours, themes, repair-only setup, jury reminder, recap
- **Identity is public:** tank name, tank colour and Discord account name are shown to everyone. A killfeed identity message (legend image + list) is posted at map release and after changes (batched, 3 quiet minutes).
- **Colours:** 16 fixed colours by room slot (White, Light Gray, Gray, Black, Brown, Red, Orange, Yellow, Lime, Green, Cyan, Light Blue, Blue, Purple, Magenta, Pink). Every tank has a border in its colour (art or plain) plus a dark + light outline. Range shading uses the viewer's colour; in-range tanks get a dashed ring.
- **Themes:** Navy (default), Charcoal, Parchment. The host picks the public board's theme; each player picks their own for private maps.
- **Initialise / Repair:** full setup only in the lobby; in scheduled, briefing, active and ended games, and at every startup, only missing things are recreated. Re-post rules needs a typed CONFIRM.
- **Jury reminder:** `remindJury` minutes before the tally, in `#jury`, pinging only jurors who have not voted; it is the optional third number in the Schedule form's reminders field (`0` = off).
- **Recap:** posted once to `#announcements` when a game ends: result, standings, kill order, jury votes by round (names only).
