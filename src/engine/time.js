// Time-of-day helpers. Times are HH:MM strings in the game time zone.
// Editable by the host (stored in the game state, survives resets); the others are minutes.
export const DEFAULT_SCHEDULE = { windowStart: '18:00', windowEnd: '20:00', remindOpen: 20, remindClose: 10, remindJury: 15, tally: 10, mapRelease: '20:00' };
export const hm = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
export const validTime = (t) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(t).trim());
export const fmt12 = (t) => { const m = typeof t === 'number' ? t : hm(t), h = Math.floor(m / 60), mm = String(m % 60).padStart(2, '0'); return `${h % 12 || 12}:${mm} ${h < 12 ? 'AM' : 'PM'}`; };
