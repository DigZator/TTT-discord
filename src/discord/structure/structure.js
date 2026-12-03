// /setup-server: creates or repairs roles, categories, channels and player rooms.
import { ChannelType } from 'discord.js';
import { ROOMS, pad } from '../util.js';

export class StructureMethods {
  // ---------- server structure ----------
  /**
   * Two modes, chosen from the game state:
   *  - FULL (lobby, i.e. before a game or after an archive/reset): creates anything missing, re-applies permissions,
   *    re-posts the rules text and the dashboards.
   *  - REPAIR (scheduled, briefing, active, ended, and every startup): only recreates what is missing (roles, categories, channels,
   *    player rooms, dashboard threads). Existing channels keep their permissions and messages; nothing is deleted or re-posted.
   *    Exception: if a ROLE had to be recreated, permissions on existing channels are re-applied, because the old role's overwrites died with it.
   */
  async setup(invokerId, { boot = false } = {}) {
    const g = this.guild, inf = this.infra, status = this.engine.state.status;
    const full = !boot && status === 'lobby', fixed = [];
    const rolesBefore = { ...inf.roles };
    const warnings = await this.ensureRoles();
    const rolesRebuilt = Object.keys(inf.roles).some((k) => inf.roles[k] !== rolesBefore[k]);
    const resetPerms = full || rolesRebuilt;
    if (invokerId) { // whoever runs setup becomes the Host
      const inv = await g.members.fetch(invokerId).catch(() => null);
      if (inv) await inv.roles.add(inf.roles.host).catch(() => warnings.push('Could not give you the Host role.'));
    }
    const OW = this.buildOW();
    const created = new Set(), repaired = new Set();
    const ensureCat = async (name) => {
      let c = inf.categories[name] ? await g.channels.fetch(inf.categories[name]).catch(() => null) : null;
      if (!c) { c = await g.channels.create({ name, type: ChannelType.GuildCategory }); inf.categories[name] = c.id; fixed.push(`category ${name}`); }
      return c;
    };
    const ensureCh = async (key, name, topic, overwrites, parent) => {
      let c = inf.channels[key] ? await g.channels.fetch(inf.channels[key]).catch(() => null) : null;
      if (!c) { c = await g.channels.create({ name, type: ChannelType.GuildText, parent: parent.id, topic, permissionOverwrites: overwrites }); inf.channels[key] = c.id; created.add(key); fixed.push(`#${name}`); }
      else if (resetPerms) await c.permissionOverwrites.set(overwrites);
      return c;
    };
    const layout = [
      ['INFORMATION', [['rules', 'rules', 'Server and channel rules', OW.readOnly], ['gamerules', 'game-rules', 'The official Tank Turn Tactics rulebook', OW.readOnly],
        ['faq', 'faq', 'Questions and clarifications', OW.chat], ['announcements', 'announcements', 'Official communications from the host and bot', OW.readOnly],
        ['victory', 'victory-board', 'Cumulative points across all games (updated automatically)', OW.readOnly]]],
      ['BATTLEFIELD', [['board', 'board-state', 'Live battlefield', OW.readOnly], ['killfeed', 'killfeed', 'Append-only public game events', OW.readOnly],
        ['world', 'world-forum', 'Open chat for everyone (no threads)', OW.chat], ['alliance', 'alliance-forum', 'Create a private thread to talk with chosen players', OW.alliance],
        ['jury', 'jury', 'Eliminated players and the host only', OW.jury]]],
    ];
    for (const [cat, chans] of layout) {
      const parent = await ensureCat(cat);
      for (const [key, name, topic, ow] of chans) await ensureCh(key, name, topic, ow, parent);
    }
    const roomsCat = await ensureCat('PLAYER ROOMS');
    for (let n = 1; n <= ROOMS; n++) await this._ensureRoom(n, roomsCat, { resetPerms, fixed, repaired });
    const hostCat = await ensureCat('HOST OPERATIONS');
    await ensureCh('control', 'main-control', 'Host control panel', OW.hidden, hostCat);
    await ensureCh('logger', 'masterlogger', 'Every action, public and private', OW.hidden, hostCat);
    const archiveCat = await ensureCat('ARCHIVE');
    await ensureCh('results', 'game-results', 'Archived game records (host only for now)', OW.hidden, archiveCat);
    this.saveInfra();

    if (full) {
      await this.syncContent();
      for (let n = 1; n <= ROOMS; n++) await this.refreshDashboard(n, { repost: true });
    } else {
      if (created.size) await this.syncContent([...created]); // only channels that were just recreated (they are empty)
      for (const n of repaired) { // rooms or dashboard threads that were recreated: give them their cards back
        const rec = this.room(n); if (!rec?.uid) continue;
        this.queueRename(n); this.queueProfile(n); if (this.released) this.touch(rec.uid, true);
      }
    }
    if (full || created.has('victory')) await this.updateVictoryBoard(); // a new channel gets its board; existing ones are left alone in repair mode
    await this.host?.refresh(full);
    if (full || created.has('board')) this.boardForce = true;
    await this.syncRoles(); // one-time sweep: everyone except Host/bots gets the right role
    const tail = warnings.map((w) => `\n⚠️ ${w}`).join('') + (invokerId ? `\nHost role <@&${inf.roles.host}> was given to you.` : '');
    if (full) return `✅ Server structure is ready. Control panel: <#${inf.channels.control}>.${tail}`;
    return `🔧 Repair only (game status: ${status}). ${fixed.length || repaired.size ? `Recreated: ${[...fixed, ...[...repaired].map((n) => `room ${pad(n)} extras`)].join(', ')}.` : 'Nothing was missing.'} ` +
      `Existing channels, permissions and messages were not touched${rolesRebuilt ? ' — except that a role had to be recreated, so permissions on existing channels were re-applied' : ''}. ` +
      `Full setup (including the rules re-post) is only available in the lobby.${tail}`;
  }

  async _ensureRoom(n, parent, { resetPerms = true, fixed = [], repaired = new Set() } = {}) {
    const inf = this.infra, g = this.guild;
    const rec = (inf.rooms[n - 1] ??= { n, channel: null, thread: null, dash: null, uid: null });
    let ch = rec.channel ? await g.channels.fetch(rec.channel).catch(() => null) : null;
    const ow = await this._roomOv(rec.uid);
    if (!ch) {
      ch = await g.channels.create({ name: `player-${pad(n)}`, type: ChannelType.GuildText, parent: parent.id, topic: 'Private planning space. Only you and the host can see this.', permissionOverwrites: ow });
      rec.channel = ch.id; rec.thread = null; rec.dash = null; rec.profile = null; fixed.push(`#player-${pad(n)}`); repaired.add(n);
    } else if (resetPerms) await ch.permissionOverwrites.set(ow);
    // Dashboard threads only exist once the map is released; repair a missing one if the game is already past that point.
    if (this.released && rec.uid) { const before = rec.thread; await this.ensureDashThread(n); if (rec.thread !== before) { repaired.add(n); if (before) fixed.push(`dashboard thread of room ${pad(n)}`); } }
    return ch;
  }
}
