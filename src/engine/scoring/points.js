// Pure scoring rules (plan section 9). Returns one row per player: { id, name, victory, placement }.
//   solo        last tank standing: placement points only (1st = 100, 2nd = 50, ...). There are no Victory Points.
//   peace       World Peace held: the survivors split the 60-point Victory pool equally. Nobody gets placement
//               points (including players eliminated earlier), and nobody else scores.
//   collective  the inactivity penalty wiped out every remaining tank: no points to anyone.
// Tanks eliminated together by the penalty share the best rank of their group (their stored placement already is that rank).
import { P0, PEACE_VP } from '../constants.js';
import { idx } from '../util.js';

export function computeScores(kind, players) {
  const all = [...players], living = all.filter((p) => p.alive);
  return all.map((p) => {
    let victory = 0, placement = 0;
    if (kind === 'solo') placement = idx(P0, p.alive ? 1 : p.placement);
    else if (kind === 'peace' && p.alive) victory = Math.floor(PEACE_VP / living.length);
    return { id: p.id, name: p.name, victory, placement };
  });
}

/** Text lines for the results announcement. */
export function describeScores(kind, rows) {
  if (kind === 'collective') return 'No points are awarded.';
  const lines = [...rows].sort((a, b) => b.victory + b.placement - (a.victory + a.placement))
    .filter((r) => r.victory + r.placement > 0)
    .map((r) => `${r.name}: ${r.victory + r.placement} pts${r.victory ? ' (World Peace victory)' : ''}`);
  const note = kind === 'peace' ? '\n*No placement points are awarded when World Peace holds.*' : '';
  return (lines.join('\n') || 'No points are awarded.') + note;
}
