// Game lifecycle: lobby -> scheduled -> briefing -> active -> ended; start, map release, first-window activation, end, manual triggers.
import { DateTime } from 'luxon';
import { ok, fail } from '../util.js';
import { defaultState } from '../state.js';

export class LifecycleMethods {
  start({ confirmed = false } = {}) {
    return this.lock.run(async () => {
      const st = this.state, n = this.players.size;
      if (st.status !== 'lobby') return fail('Game is not in the lobby.');
      if (n < this.minPlayers) return fail(`Need at least ${this.minPlayers} players (${n} joined).`);
      const want = st.settings?.expectedPlayers ?? this.maxPlayers;
      if (n < want && !confirmed)
        return { ...fail(`Only ${n}/${want} players have joined.`), code: 'confirm-start', count: n };
      this._lockGrid();
      if (!this._gridFits(st.grid, n)) { st.grid = null; return fail(`A ${this.gridInfo().size}×${this.gridInfo().size} grid is too small for ${n} players. Raise the grid size in Settings.`); }
      st.startedAt = this.now().toISO();
      this._log('start', `${n} players, grid ${st.grid}×${st.grid}`);
      this._event('game.start', { players: n, grid: st.grid, minPlayers: this.minPlayers, expectedPlayers: st.settings?.expectedPlayers ?? null, tz: this.tz, schedule: { ...this.sch } });
      this.hooks.scheduleChanged?.(); // the rulebook quotes the grid
      const at = this.mapTime(), first = this.firstWindowAfter(at), u = (dt) => Math.floor(dt.toSeconds());
      if (at <= this.now()) { await this._openMap(); return ok('Game started: the map is open.'); }
      Object.assign(st, { status: 'scheduled', mapAt: at.toISO() });
      this._saveState(); this.hooks.touchAll?.();
      await this.announce(`🗓️ **Tank Turn Tactics is scheduled.** ${n} tanks.\nThe map and the alliance forum open <t:${u(at)}:t> (<t:${u(at)}:R>). Starting positions stay hidden until then.\nThe first operation window (${this.windowStamp()}) opens <t:${u(first)}:F>.`, { channel: 'announcements' });
      return ok(`Game scheduled. The map opens <t:${u(at)}:R>.`);
    });
  }

  _spawnAll() {
    const tiles = [], size = this.gridSize();
    for (let x = 0; x < size; x++) for (let y = 0; y < size; y++) tiles.push([x, y]);
    for (let i = tiles.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [tiles[i], tiles[j]] = [tiles[j], tiles[i]]; }
    for (const p of this.players.values()) { [p.x, p.y] = tiles.pop(); p.active = false; this._save(p); }
  }

  // Scheduled -> Briefing (map release). Tanks keep the 3 hearts / range 2 / 2 AP they were created with.
  async _openMap() {
    const st = this.state, now = this.now(), act = this.firstWindowAfter(now), u = (dt) => Math.floor(dt.toSeconds());
    this._spawnAll();
    Object.assign(st, { status: 'briefing', mapAt: null, mapOpenedAt: now.toISO(), activateAt: act.toISO(), cursor: this.gnow().toISO(),
      round: 1, voteOpen: false, pendingBonus: {} });
    this._saveState();
    this._log('map', `released, ${this.players.size} tanks placed; first window ${act.toISO()}`);
    this._event('game.map', { grid: this.gridSize(), firstWindow: act.toISO() }, { key: 'map' });
    this.hooks.touchAll?.();
    await this.announce(`🗺️ **The map is open!** Every tank has been placed on the grid and the alliance forum is now open.\nEach tank has 3 hearts, range 2 and 2 AP. Study the board and make your plans.\nThe first operation window opens <t:${u(act)}:F> (<t:${u(act)}:R>); no AP is granted for it.`, { channel: 'announcements' });
    this.hooks.mapRelease?.(); // Discord layer opens the alliance forum and creates dashboards (not awaited: it must not hold the engine lock)
  }

  // Briefing -> Active, at the first 6 PM after the map opened: dashboards go live, no AP, no jury tally.
  async _activate({ windowOpen = true } = {}) {
    const st = this.state;
    for (const p of this.living()) { p.active = false; this._save(p); }
    const a = DateTime.fromISO(st.activateAt).minus(this.shiftMs()), c = DateTime.fromISO(st.cursor); // the cursor is in game-clock time
    Object.assign(st, { status: 'active', voteOpen: true, cursor: (c > a ? c : a).toISO() }); // cursor jump: the 6 PM daily event must not also fire
    this._saveState();
    this._log('activate', 'first operation window open; no AP granted');
    this._event('game.activate', {}, { key: 'activate' });
    this.hooks.touchAll?.();
    await this.announce(windowOpen ? `🔔 **${this.startStamp()} — the first operation window is open until ${this.endStamp()}.** Dashboards are live. No AP is granted for this first window.`
      : `🔔 **The game is now active.** Dashboards are live, but the first operation window was skipped because of the pause: it opens ${this.startStamp()} on the next day. No AP is granted for it.`, { channel: 'announcements' });
  }

  newGame() {
    return this.lock.run(async () => {
      await this.store.archiveGame();
      this.players.clear(); this.votes = {}; this.state = { ...defaultState(), schedule: this.state.schedule, settings: this.state.settings }; this._saveState(); // schedule and settings survive resets
      this._resetEvents(); this._event('game.reset', {});
      this.hooks.jury?.();
      return ok('🔄 Game reset. Players can /join again. The victory board is kept.');
    });
  }

  endGame() {
    return this.lock.run(async () => {
      const st = this.state;
      if (!['scheduled', 'briefing', 'active'].includes(st.status)) return fail('There is no running or scheduled game to end.');
      st.status = 'ended'; st.paused = false; st.peaceActive = false; st.endedAt = new Date().toISOString();
      this._saveState(); this._log('end', 'ended by host'); this._event('game.end', { kind: 'host' }); this.hooks.touchAll?.();
      await this.announce('🏁 **The game was ended by the host.** No points are awarded.', { channel: 'announcements' });
      return ok('🏁 Game ended. Use **Archive** to save it and prepare the next game.');
    });
  }

  trigger(name) {
    return this.lock.run(async () => {
      const st = this.state;
      if (name === 'map') { if (st.status !== 'scheduled') return fail('The game is not scheduled.'); await this._openMap(); }
      else if (name === 'activate') { if (st.status !== 'briefing') return fail('The game is not in the briefing.'); await this._activate(); }
      else if (['tally', 'daily', 'penalty'].includes(name)) {
        if (st.status !== 'active') return fail('The game is not active.');
        await this._runScheduled(name, 0, true, null); // manual: the idempotency check does not apply
      } else return fail('Unknown event.');
      this._saveState(); this._flush('trigger');
      return ok(`Triggered **${name}** manually.`);
    });
  }
}
