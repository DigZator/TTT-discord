// /setup-server: creates or repairs roles, categories, channels and player rooms.
import { ChannelType } from 'discord.js';
import { ROOMS, pad } from '../util.js';

export class StructureMethods {
  // ---------- server structure ----------
  /** Creates anything missing and re-applies permissions. boot=true is the quiet repair run at startup. */
  async setup(invokerId, { boot = false } = {}) {
    const g = this.guild, inf = this.infra;
    const warnings = await this.ensureRoles();
    if (invokerId) { // whoever runs setup becomes the Host
      const inv = await g.members.fetch(invokerId).catch(() => null);
      if (inv) await inv.roles.add(inf.roles.host).catch(() => warnings.push('Could not give you the Host role.'));
    }
    const OW = this.buildOW();
    const created = new Set();
    const ensureCat = async (name) => {
      let c = inf.categories[name] ? await g.channels.fetch(inf.categories[name]).catch(() => null) : null;
      if (!c) { c = await g.channels.create({ name, type: ChannelType.GuildCategory }); inf.categories[name] = c.id; }
      return c;
    };
    const ensureCh = async (key, name, topic, overwrites, parent) => {
      let c = inf.channels[key] ? await g.channels.fetch(inf.channels[key]).catch(() => null) : null;
      if (!c) { c = await g.channels.create({ name, type: ChannelType.GuildText, parent: parent.id, topic, permissionOverwrites: overwrites }); inf.channels[key] = c.id; created.add(key); }
      else await c.permissionOverwrites.set(overwrites);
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
    for (let n = 1; n <= ROOMS; n++) await this._ensureRoom(n, roomsCat);
    const hostCat = await ensureCat('HOST OPERATIONS');
    await ensureCh('control', 'main-control', 'Host control panel', OW.hidden, hostCat);
    await ensureCh('logger', 'masterlogger', 'Every action, public and private', OW.hidden, hostCat);
    const archiveCat = await ensureCat('ARCHIVE');
    await ensureCh('results', 'game-results', 'Archived game records (host only for now)', OW.hidden, archiveCat);
    this.saveInfra();

    if (boot) { if (created.size) await this.syncContent([...created]); }
    else {
      await this.syncContent();
      for (let n = 1; n <= ROOMS; n++) await this.refreshDashboard(n, { repost: true });
    }
    await this.updateVictoryBoard(); // posts the board if the channel is new or its message was deleted
    await this.host?.refresh(!boot);
    this.boardForce = true;
    await this.syncRoles(); // one-time sweep: everyone except Host/bots gets the right role
    return `✅ Server structure is ready. Control panel: <#${inf.channels.control}>.` +
      (invokerId ? ` Host role <@&${inf.roles.host}> was given to you.` : '') + warnings.map((w) => `\n⚠️ ${w}`).join('');
  }

  async _ensureRoom(n, parent) {
    const inf = this.infra, g = this.guild;
    const rec = (inf.rooms[n - 1] ??= { n, channel: null, thread: null, dash: null, uid: null });
    let ch = rec.channel ? await g.channels.fetch(rec.channel).catch(() => null) : null;
    const ow = await this._roomOv(rec.uid);
    if (!ch) {
      ch = await g.channels.create({ name: `player-${pad(n)}`, type: ChannelType.GuildText, parent: parent.id, topic: 'Private planning space. Only you and the host can see this.', permissionOverwrites: ow });
      rec.channel = ch.id; rec.thread = null; rec.dash = null; rec.profile = null;
    } else await ch.permissionOverwrites.set(ow);
    // Dashboard threads only exist once the map is released; repair a missing one if the game is already past that point.
    if (this.released && rec.uid) await this.ensureDashThread(n);
    return ch;
  }
}
