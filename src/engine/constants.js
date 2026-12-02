// Game constants and tiny pure helpers.
export const GRID = 16;
export const COLS = 'ABCDEFGHIJKLMNOP';
export const THRESH = [2, 5, 9, 14, 20];          // cumulative AP for range 3..7
export const MAX_HEARTS = 4, START_HEARTS = 3, START_AP = 2, HEAL_COST = 3;
export const JURY_VOTES_FOR_BONUS = 3;
export const PEACE_HOURS = 72, PEACE_MAX_TANKS = 3;
export const PEACE_VP = 60;                                // Victory pool split equally by World Peace survivors
export const P0 = [100, 50, 25, 12, 6, 3, 1];             // placement points by rank (solo outcome only), 0 from rank 8
export const STALE_MIN = 15;                               // skip missed penalties older than this (bot was offline)
export const REMINDER_STALE_MIN = 3;                       // a reminder this late is noise, so it is skipped

export const tile = (x, y) => `${COLS[x]}${y + 1}`;
export const rangeOf = (p) => 2 + THRESH.filter((t) => p.invested >= t).length;
export const dist = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
