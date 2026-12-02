# 🎮 Tank Turn Tactics: Rulebook

## The board
A **16×16 grid** (columns A–P, rows 1–16, row 1 at the top). Up to **15 tanks**. Spawn tiles are random and stay hidden until the map is released.

## Starting values
**3 hearts** (max 4), **range 2**, **2 AP**.

## Action Points (AP)
- Every living tank gets **+1 AP at {{start}}** each day. The first {{start}} only activates the game and grants no AP.
- A tank with **3 or more jury votes** (counted at {{tally}}) gets **+1 bonus AP** at {{start}}.

## Operation window: {{window}} daily
You can only act during the window. Actions are processed immediately, in the order the bot receives them.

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
