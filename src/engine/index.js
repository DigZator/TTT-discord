// Tank Turn Tactics engine. All mutations run under one mutex, so every command is
// processed immediately and one at a time, in the order the bot receives it.
// The class is assembled from feature mixins (schedule, lifecycle, scoring, play, players, queries).
import { Mutex, mixin } from './util.js';
import { defaultState } from './state.js';
import { DEFAULT_SCHEDULE } from './time.js';
import { ScheduleMethods } from './schedule/schedule.js';
import { LifecycleMethods } from './lifecycle/lifecycle.js';
import { PauseMethods } from './lifecycle/pause.js';
import { SchedulerMethods } from './lifecycle/scheduler.js';
import { ScoringMethods } from './scoring/scoring.js';
import { ActionMethods } from './play/actions.js';
import { GovernanceMethods } from './play/governance.js';
import { RosterMethods } from './players/roster.js';
import { AdminMethods } from './players/admin.js';
import { QueryMethods } from './queries.js';

export { GRID, COLS, THRESH, tile, rangeOf } from './constants.js';
export { DEFAULT_SCHEDULE, fmt12 } from './time.js';

export class Engine {
  constructor(store, { tz, announce, minPlayers = 2, maxPlayers = 15 }) {
    this.store = store; this.tz = tz; this.announce = announce;
    this.minPlayers = minPlayers; this.maxPlayers = maxPlayers;
    this.lock = new Mutex();
    this.players = new Map(); this.votes = {}; this.state = defaultState();
    this.hooks = {}; this.infra = null; // hooks: touch(uid), touchAll(), log(text) — set by the Discord layer
  }

  async init() {
    const { players, votes, state, infra } = await this.store.load();
    for (const p of players) this.players.set(p.id, p);
    this.votes = votes;
    this.state = { ...defaultState(), ...(state ?? {}) };
    this.infra = infra;
  }

  get sch() { return { ...DEFAULT_SCHEDULE, ...(this.state.schedule ?? {}) }; }

  isPre() { return ['lobby', 'scheduled', 'briefing'].includes(this.state.status); }   // nobody has acted yet

  isLive() { return ['briefing', 'active'].includes(this.state.status); }              // tanks have positions

  living() { return [...this.players.values()].filter((p) => p.alive); }

  _save(...ps) { ps.forEach((p) => { this.store.savePlayer(p); this.hooks.touch?.(p.id); }); }

  _saveState() { this.store.saveState(() => this.state); } // a getter: a queued save must write the CURRENT state, even after a reset replaced the object

  _log(event, detail = '') { this.store.log(event, detail); this.hooks.log?.(`📒 **${event}** ${detail}`); }
}

mixin(Engine, ScheduleMethods, LifecycleMethods, PauseMethods, SchedulerMethods, ScoringMethods, ActionMethods, GovernanceMethods, RosterMethods, AdminMethods, QueryMethods);