// Read-only helpers: status text, snapshots, targeting.
import { THRESH, MAX_HEARTS, tile, rangeOf, dist } from './constants.js';
import { ok, fail } from './util.js';
import { buildReplay } from '../replay/export.js';

export const NONE = '__none__', AMBIGUOUS = '__ambiguous__';

export class QueryMethods {
  tankList() {
    return this.living().filter((p) => p.x != null).sort((a, b) => a.y - b.y || a.x - b.x).map((p) => `${tile(p.x, p.y)} — ${p.name}`).join('\n');
  }

  day() { return ['active', 'ended'].includes(this.state.status) ? this.state.round : 0; } // round 1 = the first operation window

  snapshot() {
    return {
      exportedAt: this.now().toISO(), state: this.state, votes: this.votes,
      players: [...this.players.values()].map(({ pageId, ...p }) => ({ ...p, tile: p.x == null ? null : tile(p.x, p.y), range: rangeOf(p) })),
    };
  }

  /** The replay JSON (see replay/export.js), built from the event log and verified against the live state. Call inside the lock, or use exportReplay(). */
  buildReplay(opts = {}) { return buildReplay({ events: this.events, players: [...this.players.values()], state: this.state, tz: this.tz, ...opts }); }

  /** Same, taken under the engine lock so the events and the live state are one consistent moment. */
  exportReplay(opts = {}) { return this.lock.run(async () => this.buildReplay(opts)); }

  // ---------- read-only ----------
  // Accepts a Discord id (from autocomplete) or, if typed by hand, a tank name or tile like "C7". A tank name that equals another tank's tile
  // (a tank called "A10" while someone stands on A10) is ambiguous: the command is refused rather than guess which one was meant.
  _resolve(text) {
    if (text === NONE) return NONE;
    if (this.players.has(text)) return text;
    const q = String(text).trim().toLowerCase();
    const hits = [...new Set(this.living().filter((p) => p.name.toLowerCase() === q || (p.x != null && tile(p.x, p.y).toLowerCase() === q)).map((p) => p.id))];
    return hits.length === 1 ? hits[0] : hits.length > 1 ? AMBIGUOUS : text;
  }

  // The reply for a target that could not be used (null = the target is fine so far).
  _badTarget(tid) {
    if (tid === NONE) return 'There is no tank in your range right now.';
    if (tid === AMBIGUOUS) return 'That matches more than one tank (a name and a tile). Pick the tank from the list instead.';
    return null;
  }

  // Living tanks inside the caller's range (for autocomplete), nearest first.
  targetsInRange(uid, query = '') {
    const p = this.players.get(uid);
    if (!this.isLive() || !p?.alive) return [];
    const q = query.toLowerCase(), r = rangeOf(p);
    return this.living().filter((t) => t.id !== uid && dist(p, t) <= r)
      .sort((a, b) => dist(p, a) - dist(p, b))
      .map((t) => ({ id: t.id, label: `${t.name} — ${tile(t.x, t.y)} (distance ${dist(p, t)})` }))
      .filter((t) => t.label.toLowerCase().includes(q)).slice(0, 25);
  }

  status(uid) {
    return this.lock.run(async () => {
      await this._tick();
      const st = this.state, p = this.players.get(uid);
      if (st.status === 'lobby') return ok(`Lobby: ${this.players.size} joined. ${p ? 'You are in.' : 'Use /join.'}`);
      if (!p) return fail('You are not in this game.');
      const nt = this.nextEventTime(), rel = nt ? `<t:${Math.floor(nt.toSeconds())}:R>` : '';
      const next = nt ? `\nNext event ${rel}` : '';
      if (st.status === 'scheduled') return ok(`🗓️ **${p.name}** — the game is scheduled. The map opens ${rel}; your starting position is assigned then.\n❤️ ${p.hearts}/${MAX_HEARTS} · ⚡ ${p.ap} AP · 🔭 range ${rangeOf(p)}`);
      if (st.status === 'briefing') return ok(`📋 **${p.name}** at **${tile(p.x, p.y)}**\n❤️ ${p.hearts}/${MAX_HEARTS} · ⚡ ${p.ap} AP · 🔭 range ${rangeOf(p)}\nBriefing: actions unlock when the first operation window opens ${rel}. No AP is granted for it.`);
      if (!p.alive) {
        const votedFor = this.votes[st.round]?.[uid];
        const vote = !st.voteOpen ? `🔒 Voting is closed until ${this.startStamp()}.`
          : votedFor ? `✅ Cast this round (for **${this.players.get(votedFor)?.name ?? 'unknown'}**)`
          : `❌ Not cast yet — use /vote before ${this.tallyStamp()}.`;
        return ok(`💀 **${p.name}** — eliminated (placement #${p.placement})\n⚖️ Jury vote this round: ${vote}${next}`);
      }
      if (st.status === 'ended') return ok(`🏁 The game has ended. **${p.name}**: ${p.alive ? `alive at ${tile(p.x, p.y)}` : `eliminated (placement #${p.placement})`}.`);
      const nx = THRESH.find((t) => t > p.invested);
      return ok(`**${p.name}** at **${tile(p.x, p.y)}**\n❤️ ${p.hearts}/${MAX_HEARTS} · ⚡ ${p.ap} AP · 🔭 range ${rangeOf(p)} ` +
        `(invested ${p.invested}${nx ? `, next at ${nx}` : ', max'})\n` +
        `Window: ${this.inWindow() ? 'OPEN' : 'closed'}\n` +
        (p.active ? `✅ Marked active this window — safe from the ${this.endStamp()} inactivity penalty.`
          : `❌ NOT marked active yet — you lose 1 heart at ${this.endStamp()} unless you take a successful action (/pass is free).`) +
        (st.peaceActive ? '\n☮️ World Peace is pending.' : '') + next);
    });
  }
}
