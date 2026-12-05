# Event schema, version 2

Generated from `schema/event.v2.json`; edit that file, then run `node tools/gen-event-docs.mjs`.

**Order.** Every command runs under the engine lock, so commands are processed one at a time. `seq` is gapless and is the only ordering key. `ts` is strictly increasing (each event takes max(now, previous + 1 ms)) and is for display and audit. There are no ties to break.

**Commands.** Every event caused by one user command shares `cmd`. A move of N tiles records N `move.step` events (own `seq` and `ts`, `step` 1 to N) followed by one `action.move` summary. `recv_ts` is when the command arrived, before it waited for the lock.

**Old logs.** Version 1 events (no `cmd`, `recv_ts`, `actor`, `input`, `outcome`, `step`) are still readable.

## Envelope

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `v` | int | yes | Schema version (2). |
| `seq` | int | yes | Gapless order within the game, from 1. The only ordering key. |
| `ts` | string | yes | Server timestamp (ISO 8601). Strictly increasing within a game; for display and audit only. |
| `type` | string | yes |  |
| `day` | int | yes |  |
| `round` | int | yes |  |
| `recv_ts` | string | no | When the command arrived at the bot, before it waited for the engine lock (events caused by a command only). |
| `cmd` | string | no | Command id. Every event produced by one user command shares it. |
| `step` | int | no | 1-based unit index inside a multi-step command (move.step). |
| `actor` | string | no | The player who issued the command. |
| `input` | object | no | The command as received (on the command's summary or failure event). |
| `outcome` | enum:ok,fail | no | ok or fail (on the command's summary or failure event). |
| `changes` | array | no | Per-tank deltas: [{uid, set}] for changed fields, {uid, set, added:true} for new tanks, {uid, removed:true} for removed tanks. |
| `state` | object | no | Changed game-state fields, as new values. |
| `key` | string | no | Idempotency key of a scheduled effect, for example daily:2026-12-09. |

## Event types

| Type | Meaning | Required fields | Optional fields |
| --- | --- | --- | --- |
| `game.start` | The Host started the game. Carries the time zone and the daily schedule in force at the start. | `players`: int, `grid`: int, `minPlayers`: int | `expectedPlayers`: any, `tz`: string, `schedule`: object |
| `game.map` | The map was released and tanks placed. | `grid`: int, `firstWindow`: string | — |
| `game.activate` | The first operation window opened. | — | — |
| `game.end` | The game ended. | `kind`: string | `scores`: array |
| `game.reset` | A new game began; the log restarted. | — | — |
| `game.pause` | The Host paused the game. Nothing scheduled fires while paused. | — | `status`: string |
| `game.resume` | The Host resumed the game. mode shift: the part of the pause that fell on the current daily cycle (shiftMs, added to state.shiftMs) moves that cycle's remaining events later; the shift ends with that cycle's window close, so the next day is on the normal schedule. mode skip: the original clock is kept; performed lists the missed events the Host chose to perform now, skipped the ones that were dropped (each also has a sched.run entry). | `minutes`: int, `mode`: enum:shift,skip | `shiftMs`: int, `skipped`: array, `caught`: array, `performed`: array, `closed`: array |
| `schedule.change` | The Host changed the daily schedule. The times are real clock times; any pause shift was absorbed into them (clearedShiftMs). | `schedule`: object | `clearedShiftMs`: int |
| `settings.change` | The Host changed game settings. | `settings`: object | — |
| `player.join` | A player joined. | `uid`: string, `username`: string|null | `slot`: any |
| `player.replace` | A tank moved to a different Discord account. | `from`: string, `to`: string, `username`: string|null | — |
| `player.remove` | A player was removed before the game started. | `uid`: string, `mode`: string | — |
| `name.change` | A tank was renamed. | `uid`: string, `name`: string | `old`: any, `tankName`: any, `host`: any |
| `action.move` | Command summary of a move. amount = the tiles that succeeded (each is a move.step under the same cmd). When a longer move stopped early, requested is what was asked and stopped says why. | `uid`: string, `dir`: string, `amount`: int | `requested`: int, `stopped`: string |
| `move.step` | One tile of a move. Carries the AP and position change for that tile. | `uid`: string, `dir`: string, `step`: int, `of`: int | — |
| `action.attack` | A tank attacked another. | `uid`: string, `target`: string, `eliminated`: boolean | — |
| `action.upgrade` | A tank invested AP in range. | `uid`: string, `amount`: int | — |
| `action.heal` | A tank healed. | `uid`: string | — |
| `action.transfer` | A tank sent AP to another. | `uid`: string, `target`: string, `amount`: int | — |
| `action.pass` | A tank passed (registered as active). | `uid`: string | — |
| `action.fail` | A rejected command. Changes nothing. | `uid`: string, `action`: string, `reason`: string | `args`: object |
| `vote.cast` | A juror voted. | `uid`: string, `target`: string | — |
| `peace.declare` | World Peace was declared. | `uid`: string | — |
| `peace.reject` | An attack rejected World Peace. | `by`: string | — |
| `eliminate` | A tank was eliminated. | `uid`: string, `cause`: string, `placement`: int | `by`: string|null |
| `jury.remind` | Jurors who had not voted were reminded. | `count`: int | — |
| `jury.round` | Full record of one jury round, written just before the tally (skipped:true = the Host chose not to count it after a pause: voting was stopped, counts and bonus are empty and the votes were discarded): who could vote, how each juror voted (null = did not vote), and votes that did not count. | `round`: int, `jurors`: array, `votes`: object, `counts`: object, `bonus`: object, `void`: object | `skipped`: boolean, `reason`: string |
| `jury.tally` | Jury tally: counted votes and bonus AP earned per tank. | `counts`: object, `bonus`: object | `skipped`: boolean |
| `ap.daily` | Daily AP grant; grants[uid] = [base, jury bonus]. | `grants`: object | — |
| `penalty` | Inactivity penalty at the window close. | `lazy`: array, `dead`: array | `skipped`: boolean |
| `admin.revive` | The Host revived a tank. | `uid`: string, `hearts`: int, `ap`: int | — |
| `admin.set` | The Host edited a tank value. | `uid`: string, `field`: string | `before`: any, `after`: any |
| `admin.flag` | The Host flagged a tank. | `uid`: string | `reason`: string|null |
| `sys.delta` | A change that no other event described (should be rare). | — | `reason`: string |
| `role.change` | A Discord game role was changed for a member. | `uid`: string, `to`: string | `from`: array, `reason`: string |
| `art.upload` | A tank's display art was set. | `uid`: string | `msgId`: string |
| `art.remove` | A tank's display art was removed. | `uid`: string | — |
| `sched.run` | A scheduled operation ran, with its result. | `name`: string, `ok`: boolean | `scheduled`: string, `lateMin`: number, `manual`: boolean, `error`: string, `skipped`: boolean, `reason`: string |
| `bot.error` | The bot caught an error. | `where`: string, `message`: string | — |
| `bot.recover` | After an unclean stop the event log corrected stored values. | `fixed`: array | — |
| `archive.step` | One step of the archive pipeline. | `step`: string, `ok`: boolean | `source`: string, `detail`: string |
