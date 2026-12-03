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
| `game.start` | The Host started the game. | `players`: int, `grid`: int, `minPlayers`: int | `expectedPlayers`: any |
| `game.map` | The map was released and tanks placed. | `grid`: int, `firstWindow`: string | — |
| `game.activate` | The first operation window opened. | — | — |
| `game.end` | The game ended. | `kind`: string | `scores`: array |
| `game.reset` | A new game began; the log restarted. | — | — |
| `game.pause` | The Host paused the game. | — | — |
| `game.resume` | The Host resumed the game. | `minutes`: int, `caught`: array, `skipped`: array | — |
| `schedule.change` | The Host changed the daily schedule. | `schedule`: object | — |
| `settings.change` | The Host changed game settings. | `settings`: object | — |
| `player.join` | A player joined. | `uid`: string, `username`: string|null | `slot`: any |
| `player.replace` | A tank moved to a different Discord account. | `from`: string, `to`: string, `username`: string|null | — |
| `player.remove` | A player was removed before the game started. | `uid`: string, `mode`: string | — |
| `name.change` | A tank was renamed. | `uid`: string, `name`: string | `old`: any, `tankName`: any, `host`: any |
| `action.move` | Command summary of a move. The tiles themselves are the move.step events under the same cmd. | `uid`: string, `dir`: string, `amount`: int | — |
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
| `jury.round` | Full record of one jury round, written just before the tally: who could vote, how each juror voted (null = did not vote), and votes that did not count. | `round`: int, `jurors`: array, `votes`: object, `counts`: object, `bonus`: object, `void`: object | — |
| `jury.tally` | Jury tally: counted votes and bonus AP earned per tank. | `counts`: object, `bonus`: object | — |
| `ap.daily` | Daily AP grant; grants[uid] = [base, jury bonus]. | `grants`: object | — |
| `penalty` | Inactivity penalty at the window close. | `lazy`: array, `dead`: array | `skipped`: boolean |
| `admin.revive` | The Host revived a tank. | `uid`: string, `hearts`: int, `ap`: int | — |
| `admin.set` | The Host edited a tank value. | `uid`: string, `field`: string | `before`: any, `after`: any |
| `admin.flag` | The Host flagged a tank. | `uid`: string | `reason`: string|null |
| `sys.delta` | A change that no other event described (should be rare). | — | `reason`: string |
| `role.change` | A Discord game role was changed for a member. | `uid`: string, `to`: string | `from`: array, `reason`: string |
| `art.upload` | A tank's display art was set. | `uid`: string | `msgId`: string |
| `art.remove` | A tank's display art was removed. | `uid`: string | — |
| `sched.run` | A scheduled operation ran, with its result. | `name`: string, `ok`: boolean | `scheduled`: string, `lateMin`: number, `manual`: boolean, `error`: string, `skipped`: boolean |
| `bot.error` | The bot caught an error. | `where`: string, `message`: string | — |
| `bot.recover` | After an unclean stop the event log corrected stored values. | `fixed`: array | — |
| `archive.step` | One step of the archive pipeline. | `step`: string, `ok`: boolean | `source`: string, `detail`: string |
