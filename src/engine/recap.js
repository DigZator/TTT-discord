// Public end-of-game recap, built from the event log and the stored votes. Pure: no Discord, no storage.
// Public by design: tank names only. No Discord IDs, usernames or host flags. Jury votes stay private during the game
// and are only revealed here, once the game has ended.
// With Show Killer off (the default) the recap names no killer and no cause for attacks and penalties, like the killfeed.
const CAUSE = { attack: (by) => (by ? `eliminated by ${by}` : 'eliminated in an attack'), penalty: () => 'eliminated by inactivity', host: () => 'eliminated by the host', removed: () => 'removed from the game' };

export function buildRecap(e) {
  const evs = e.events ?? [], name = (id) => e.players.get(id)?.name ?? 'a tank';
  const end = [...evs].reverse().find((ev) => ev.type === 'game.end'), kind = end?.kind ?? 'host';
  const points = new Map((end?.scores ?? []).map((s) => [s.uid, s.victory + s.placement]));
  const players = [...e.players.values()];

  const revivedAfter = (uid, idx) => evs.slice(idx + 1).some((ev) => ev.type === 'admin.revive' && ev.uid === uid);
  const kills = evs.map((ev, idx) => [ev, idx]).filter(([ev]) => ev.type === 'eliminate')
    .map(([ev, idx], k) => ({ n: k + 1, victim: name(ev.uid), how: e.showKiller || !['attack', 'penalty'].includes(ev.cause) ? (CAUSE[ev.cause] ?? (() => 'eliminated'))(ev.by ? name(ev.by) : null) : 'eliminated', revived: revivedAfter(ev.uid, idx) }));

  const survivors = players.filter((p) => p.alive);
  const winners = kind === 'solo' ? players.filter((p) => p.placement === 1) : kind === 'peace' ? survivors : [];
  const rank = (p) => (p.alive ? (kind === 'host' ? 0 : 1) : p.placement ?? 99);
  const standings = [...players].sort((a, b) => rank(a) - rank(b) || (a.seq ?? 0) - (b.seq ?? 0) || a.name.localeCompare(b.name))
    .map((p) => ({ rank: p.alive && kind === 'host' ? null : rank(p), name: p.name, alive: p.alive, points: points.get(p.id) ?? null }));

  const rounds = Object.keys(e.votes ?? {}).map(Number).sort((a, b) => a - b).map((r) => {
    const votes = Object.entries(e.votes[r] ?? {}).map(([v, t]) => ({ voter: name(v), target: name(t) })).sort((a, b) => a.voter.localeCompare(b.voter));
    const counts = {}; for (const v of votes) counts[v.target] = (counts[v.target] ?? 0) + 1;
    return { round: r, votes, counts };
  }).filter((r) => r.votes.length);

  return { kind, winners: winners.map((p) => p.name), standings, kills, rounds };
}

const HEAD = { solo: (r) => `🏆 **${r.winners[0] ?? 'A tank'} won — last tank standing.**`, peace: (r) => `☮️ **World Peace held.** Survivors: ${r.winners.join(', ')}.`,
  collective: () => '💥 **Collective loss** — nobody survived the inactivity penalty.', host: () => '🏁 **The host ended the game.** No points were awarded.' };

/** The recap as Discord-ready text blocks (each under 1900 characters). */
export function formatRecap(r) {
  const out = [];
  const stand = r.standings.map((s) => `${s.rank ?? '–'}. ${s.name}${s.alive ? ' (alive at the end)' : ''}${s.points ? ` — ${s.points} pts` : ''}`);
  const kills = r.kills.length ? r.kills.map((k) => `${k.n}. ${k.victim} — ${k.how}${k.revived ? ' (later revived)' : ''}`) : ['Nobody was eliminated.'];
  const blocks = [[`🧾 **Game recap**\n${(HEAD[r.kind] ?? HEAD.host)(r)}`, ''], ['**Final standings**', stand.join('\n')], ['**Kill order**', kills.join('\n')]];
  if (r.rounds.length) {
    const lines = r.rounds.map((x) => `**Round ${x.round}** — ${x.votes.map((v) => `${v.voter} → ${v.target}`).join(', ')}  *(${Object.entries(x.counts).map(([t, c]) => `${t} ${c}`).join(', ')})*`);
    blocks.push(['**Jury votes** (revealed now that the game is over)', lines.join('\n')]);
  }
  let cur = '';
  const push = (t) => { if (cur && (cur + '\n\n' + t).length > 1900) { out.push(cur); cur = t; } else cur = cur ? `${cur}\n\n${t}` : t; };
  for (const [title, body] of blocks) {
    if (!body) { push(title); continue; }
    const lines = body.split('\n'); let part = title;
    for (const l of lines) { if ((part + '\n' + l).length > 1800) { push(part); part = `${title} *(cont.)*`; } part += `\n${l.slice(0, 600)}`; }
    push(part);
  }
  if (cur) out.push(cur);
  return out;
}
