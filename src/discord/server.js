// Discord-facing layer: the Server object holds the client, the engine and the stored server structure.
// Its behaviour is assembled from feature mixins: logging, board, roles, structure, rooms (+ naming, profile, dashboards).
import { PermissionFlagsBits as P } from 'discord.js';
import { Art } from '../art/art.js';
import { NOPING } from './util.js';
import { mixin } from '../engine/util.js';
import { LoggingMethods } from './logging.js';
import { BoardMessageMethods } from './board/boardMessage.js';
import { VictoryMethods } from './victory/victory.js';
import { RoleMethods } from './roles/roles.js';
import { PermissionMethods } from './roles/permissions.js';
import { StructureMethods } from './structure/structure.js';
import { ContentMethods } from './structure/content.js';
import { ReleaseMethods } from './structure/release.js';
import { RoomMethods } from './rooms/rooms.js';
import { ColorMethods } from './rooms/colors.js';
import { IdentityMethods } from './identity.js';
import { RecapMethods } from './recap.js';
import { NamingMethods } from './rooms/naming.js';
import { ProfileMethods } from './rooms/profile.js';
import { DashboardMethods } from './rooms/dashboard.js';
import { HistoryMethods } from './rooms/history.js';
import { BackupMethods } from './backup.js';

export class Server {
  constructor(client, engine, store, env) {
    Object.assign(this, { client, engine, store, env });
    this.guild = null; this.infra = null; this.host = null;
    this.ui = new Map();          // uid -> { target }
    this.dirty = new Map();       // room n -> repost?
    this.logQ = []; this.recent = []; this.actions = [];
    this.boardDirty = false; this.boardForce = false; this.lastSig = ''; this.lastBoardAt = 0;
    this.juryDirty = false; this._rolesBusy = false; this._rolesAgain = false; this._membersLoaded = false;
    this.art = new Art(this);
    this.renameQ = new Set(); this.renameLog = new Map(); // room n -> pending rename; room n -> recent rename timestamps (Discord allows 2 per 10 min)
    this.profileQ = new Set();
    this.histQ = new Map();       // uid -> queued private history lines
    this.backupWanted = null; this.lastBackupAt = 0; this._backing = false;
    this._vbBusy = false; this._vbAgain = false; // victory board repaint guard
  }

  async init() {
    this.guild = await this.client.guilds.fetch(this.env.GUILD_ID);
    this.infra = this.engine.infra ?? {};
    this.infra.channels ??= {}; this.infra.categories ??= {}; this.infra.rooms ??= []; this.infra.roles ??= {};
    if (this.infra.hostRole && !this.infra.roles.host) this.infra.roles.host = this.infra.hostRole; // older saves
    delete this.infra.auto; delete this.infra.hostRole;                                              // hostless mode no longer exists
    this.engine.infra = this.infra;
    const every = { board: 2000, log: 1500, backup: 60000, history: 900, identity: 15000, recap: 5000 };
    const safe = (name, fn) => setInterval(() => fn().catch((e) => this.error(e, name)), every[name] ?? 700);
    safe('board', () => this.boardTick()); safe('dash', () => this.dashWorker()); safe('log', () => this.flushLog());
    safe('history', () => this.historyWorker()); safe('backup', () => this.backupWorker());
    safe('jury', () => this.juryWorker()); safe('rename', () => this.renameWorker()); safe('profile', () => this.profileWorker()); safe('identity', () => this.identityWorker()); safe('recap', () => this.recapWorker());
    setInterval(() => this.art.loadAll().catch((e) => this.error(e, 'art refresh')), 6 * 3600e3); // keeps the CDN links fresh
  }

  get ready() { return !!this.infra?.channels?.killfeed; }

  saveInfra() { this.store.saveInfra(this.infra); }

  async chan(key) { const id = this.infra?.channels?.[key]; return id ? this.client.channels.fetch(id).catch(() => null) : null; }

  get hostRoleId() { return this.infra?.roles?.host; }

  isHost(i) {
    if (i.memberPermissions?.has(P.Administrator)) return true;
    const r = i.member?.roles, h = this.hostRoleId;
    return !!h && (Array.isArray(r) ? r.includes(h) : r?.cache?.has(h));
  }

  displayName(i) { return i.member?.displayName ?? i.user.username; }

  // ---------- posting ----------
  async post(key, text, extra = {}) {
    const ch = await this.chan(key);
    if (!ch) { console.log(`[${key}] ${text}`); return null; }
    return ch.send({ content: text.slice(0, 2000), allowedMentions: NOPING, ...extra });
  }

  /** Engine callback. Default = #killfeed (append-only); official comms go to #announcements. */
  async announce(text, opts = {}) {
    if (opts.channel === 'announcements') await this.post('announcements', text);
    else if (opts.channel === 'jury') await this.post('jury', text, { allowedMentions: { users: opts.mention ?? [] } }); // pings only the jurors who still have to vote
    else {
      this.recent.push({ t: Date.now(), text: text.split('\n')[0].slice(0, 160) });
      this.recent = this.recent.slice(-20);
      const role = opts.pingTank ? this.infra?.roles?.tank : null; // CF-16: the two window reminders ping the Tank role
      if (role) await this.post('killfeed', `<@&${role}> ${text}`, { allowedMentions: { roles: [role] } });
      else await this.post('killfeed', text);
    }
    this.boardDirty = true;
  }
}

mixin(Server, LoggingMethods, BoardMessageMethods, VictoryMethods, RoleMethods, PermissionMethods, StructureMethods, ContentMethods, ReleaseMethods, RoomMethods, ColorMethods, IdentityMethods, RecapMethods, NamingMethods, ProfileMethods, DashboardMethods, HistoryMethods, BackupMethods);
