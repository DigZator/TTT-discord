// Victory Board text (pure, no Discord code). Layout is deliberately simple: the plan says it is reworked after the first game.
// Rows: { name, victory, placement, total, games }.
const LIMIT = 4000; // embed description max is 4096; leave room for the footer line

/** Sorts by total points (then name) and assigns ranks; equal totals share a rank (1, 2, 2, 4). */
export function rankScores(rows) {
  const sorted = [...rows].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  let rank = 0;
  return sorted.map((r, i) => {
    if (i === 0 || r.total !== sorted[i - 1].total) rank = i + 1;
    return { ...r, rank };
  });
}

const MEDAL = { 1: '🥇', 2: '🥈', 3: '🥉' };
const clean = (s) => String(s).replace(/[`*_~|>\\]/g, '').replace(/\s+/g, ' ').trim() || '—';

/** The embed description: one line per player, cut off (with a count) if it would not fit. */
export function formatVictoryBoard(rows) {
  if (!rows.length) return '*No games have been scored yet. Points appear here when a game ends.*';
  const ranked = rankScores(rows), lines = []; let used = 0;
  for (const r of ranked) {
    const line = `${MEDAL[r.rank] ?? `**${r.rank}.**`} **${clean(r.name)}** — ${r.total} pts` +
      ` (${r.victory} victory + ${r.placement} placement · ${r.games} game${r.games === 1 ? '' : 's'})`;
    if (used + line.length + 1 > LIMIT - 60) { lines.push(`*…and ${ranked.length - lines.length} more.*`); break; }
    lines.push(line); used += line.length + 1;
  }
  return lines.join('\n');
}
