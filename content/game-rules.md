# 🎮 Tank Turn Tactics: Rulebook

## The board
A square grid sized to the number of players: **{{grid}} this game** (columns A–{{lastcol}}, rows 1–{{size}}, row 1 at the top). The host can adjust it before the game starts. A game needs at least **{{minplayers}} players** and holds up to **15 tanks**. Spawn tiles are random and stay hidden until the map is released.

## Starting values
**3 hearts** (max 4), **range 2**, **2 AP**.

## Action Points (AP)
- Every living tank gets **+1 AP at {{start}}** each day. The first {{start}} only activates the game and grants no AP.
- **Jury bonus:** every complete group of **3 jury votes** a living tank received (counted at {{tally}}) gives it **+1 bonus AP** at {{start}}: 0–2 votes = 0, 3–5 = 1, 6–8 = 2, 9–11 = 3, and so on. There is no cap.

## Operation window: {{window}} daily
You can only act during the window.

**Several actions per window:** you may take as many actions as you like during the window, as long as you have enough AP and each action is valid. Actions are resolved immediately, in the order the bot receives them; they are not queued. An invalid action does not cost AP and does not count as activity.

| Action | Cost | Effect |
|---|---|---|
| **Move** | 1 AP per tile | Straight line (up/down/left/right). The whole path must be free and on the grid |
| **Attack** | 1 AP | Deals 1 damage to a tank within your range |
| **Heal** | 3 AP | +1 heart (max 4) |
| **Invest in range** | any AP | Cumulative AP invested: 2 → range 3, 5 → range 4, 9 → range 5, 14 → range 6, 20 → range 7 (max) |
| **Transfer** | free | Send AP to a tank within your range |
| **Pass** | free | Marks you as active without spending AP |

Range is measured in tiles (|dx| + |dy|).

## Inactivity penalty ({{end}})
A tank that took **no action** (including Pass) during the window loses **1 heart**. At 0 hearts it is eliminated.

## Elimination and the jury
A tank at 0 hearts is eliminated and joins the **Jury**. Jurors keep their room, can chat in `#jury`, and cast one vote per round for a living tank.

## World Peace
When **3 or fewer** tanks remain, any of them can declare World Peace (once per game). It holds if **no successful attack** happens for **72 hours**. A successful attack rejects the peace. Inactivity-penalty eliminations do not cancel it.

## Game end and points
| Outcome | Points |
|---|---|
| **Last tank standing** | Placement points only: 1st 100, 2nd 50, 3rd 25, 4th 12, 5th 6, 6th 3, 7th 1, then 0 |
| **World Peace holds** | Survivors split a 60-point pool equally. Players eliminated while peace was pending score 0 |
| **Collective loss** | The penalty eliminates every remaining tank: no points to anyone |

Tanks eliminated at the same moment by the penalty share the best rank of their group.

## Channels
`#board-state` (live map) · `#killfeed` (public events) · `#world-forum` (open chat) · `#alliance-forum` (private threads, opens with the map) · `#announcements` (official messages).

## Glossary
**AP (Action Points):** the currency for moving, attacking, healing and investing. Unspent AP carries over.

**Operation window:** the daily period ({{window}}) in which actions are accepted.

**Range:** how far a tank can attack or transfer, in tiles. Starts at 2; raised by investing AP.

**Manhattan distance:** distance counted as |dx| + |dy|, with no diagonal shortcuts. Range uses it.

**Moving several tiles:** each tile is checked separately. If a tile is blocked, off the grid or you run out of AP, that tile and the rest of the move fail; the tiles before it stand and cost AP. If the first tile fails, nothing happens and nothing is spent.

**Successful action:** any accepted action (move, attack, heal, invest, transfer or pass). It counts as activity for the inactivity penalty.

**Inactivity penalty:** −1 heart at the end of a window for every tank that took no successful action.

**Elimination:** a tank reaching 0 hearts. It leaves the board and joins the jury.

**Jury round:** one voting cycle: eliminated players vote during the day, votes are counted at {{tally}} and the bonus AP is paid when the next window opens.

**World Peace:** the 72-hour truce a tank can declare when 3 or fewer tanks remain.

**Collective loss:** the inactivity penalty eliminates every remaining tank at once: nobody scores.

**Placement points:** points for finishing position (1st 100, 2nd 50 …). Used when one tank remains.

**Masterlogger:** the host-only audit log of every action, failure and system event. Your own history is posted privately in your player room.
