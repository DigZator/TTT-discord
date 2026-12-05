// Host-editable game settings (minimum players, grid size, expected players) and the grid rules.
import { GRID, MIN_GRID, MAX_GRID, MIN_TILES_PER_PLAYER, recommendedGrid } from './constants.js';
import { ok, fail } from './util.js';

export class SettingsMethods {
  /** Minimum players needed to start: the host's setting, else the MIN_PLAYERS default. */
  get minPlayers() { return this.state.settings?.minPlayers ?? this.minDefault; }

  /** The grid side in use: fixed once the game started, otherwise what the game would use now. */
  gridSize() { return this.gridInfo().size; }

  gridInfo() {
    const st = this.state, s = st.settings ?? {}, joined = this.players.size, basis = s.expectedPlayers ?? joined;
    const recommended = recommendedGrid(basis);
    if (st.grid) return { size: st.grid, auto: s.gridSize == null, recommended, basis, locked: true };
    if (st.status !== 'lobby') return { size: GRID, auto: false, recommended, basis, locked: true }; // a game that started before grids were variable
    return { size: s.gridSize ?? recommended, auto: s.gridSize == null, recommended, basis, locked: false };
  }

  /** Called by start(): fixes the grid for this game. */
  _lockGrid() { const s = this.state.settings ?? {}; this.state.grid = s.gridSize ?? recommendedGrid(this.players.size); }

  /** patch: { minPlayers, gridSize, expectedPlayers }. undefined = keep, ''/null = clear (minPlayers falls back to the default). Lobby only. */
  setSettings(patch) {
    return this.lock.run(async () => {
      const st = this.state;
      if (st.status !== 'lobby') return fail('Settings can only be changed while the game is in the lobby.');
      const cur = { ...(st.settings ?? {}) }, next = { ...cur };
      const num = (v) => (v === '' || v == null ? null : Number(String(v).trim()));
      if (patch.minPlayers !== undefined) {
        const v = num(patch.minPlayers);
        if (v != null && (!Number.isInteger(v) || v < 2 || v > this.maxPlayers)) return fail(`Minimum players must be a whole number from 2 to ${this.maxPlayers}.`);
        next.minPlayers = v;
      }
      if (patch.gridSize !== undefined) {
        const v = num(patch.gridSize);
        if (v != null && (!Number.isInteger(v) || v < MIN_GRID || v > MAX_GRID)) return fail(`Grid size must be a whole number from ${MIN_GRID} to ${MAX_GRID} (or empty for automatic).`);
        next.gridSize = v;
      }
      if (patch.expectedPlayers !== undefined) {
        const v = num(patch.expectedPlayers);
        if (v != null && (!Number.isInteger(v) || v < 2 || v > this.maxPlayers)) return fail(`Expected players must be a whole number from 2 to ${this.maxPlayers} (or empty).`);
        next.expectedPlayers = v;
      }
      st.settings = next; this._saveState();
      this._event('settings.change', { settings: next });
      this._flush('settings');
      this.hooks.touchAll?.(); this.hooks.scheduleChanged?.(); // the rulebook text quotes the grid and minimum
      const g = this.gridInfo();
      return ok(`⚙️ Settings saved: minimum ${this.minPlayers} players · grid ${g.size}×${g.size}${g.auto ? ' (automatic)' : ''} · expected players ${next.expectedPlayers ?? 'not set'}.`);
    });
  }

  /** CF-10: Show Killer. false (default) = the killfeed names only the victim; true = a killing blow names the killer and a penalty elimination reads "eliminated by inactivity". Host-changeable at any time. */
  get showKiller() { return !!this.state.settings?.showKiller; }

  setShowKiller(on) {
    return this.lock.run(async () => {
      const st = this.state, before = this.showKiller;
      st.settings = { ...(st.settings ?? {}), showKiller: !!on }; this._saveState();
      this._event('settings.change', { settings: st.settings });
      this._flush('settings');
      return ok(`🎯 Show Killer is now **${on ? 'ON' : 'OFF'}** (was ${before ? 'on' : 'off'}).`);
    });
  }

  /** Overcrowding guard used by start(). */
  _gridFits(size, n) { return size * size >= n * MIN_TILES_PER_PLAYER; }
}
