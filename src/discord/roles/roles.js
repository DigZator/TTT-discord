// Host / Bots / Tank / Jury / Spectator roles and syncing them to the game state.
import { PermissionFlagsBits as P } from 'discord.js';

const ROLE_DEFS = {
  host: { name: 'Host', color: 0xf1c40f, hoist: true, perms: [P.Administrator] },
  bots: { name: 'Bots', perms: [] },                      // created empty; permissions are managed as bots are added
  tank: { name: 'Tank', color: 0x57f287, hoist: true, perms: [] },
  jury: { name: 'Jury', color: 0x747f8d, hoist: true, perms: [] },
  spectator: { name: 'Spectator', perms: [] },
};

export class RoleMethods {
  /** Members who are neither bots nor the host: the people who could play. */
  humanMemberCount() {
    const host = this.hostRoleId;
    return this.guild?.members.cache.filter((m) => !m.user.bot && !(host && m.roles.cache.has(host)) && !m.permissions.has('Administrator')).size ?? 0;
  }

  // ---------- roles ----------
  /** Creates any missing game role and verifies the bot's own role sits above them. Returns warnings. */
  async ensureRoles() {
    const g = this.guild, inf = this.infra, warnings = [];
    for (const [key, d] of Object.entries(ROLE_DEFS)) {
      let role = inf.roles[key] ? await g.roles.fetch(inf.roles[key]).catch(() => null) : null;
      const base = { name: d.name, hoist: !!d.hoist, mentionable: false, ...(d.color ? { color: d.color } : {}), reason: 'Tank Turn Tactics setup' };
      if (!role) {
        try { role = await g.roles.create({ ...base, permissions: d.perms }); }
        catch (err) {
          if (key !== 'host') throw err;
          role = await g.roles.create({ ...base, permissions: [] });
          warnings.push('The Host role was created WITHOUT Administrator (the bot lacks it). Give the bot Administrator, or grant Host the Administrator permission yourself.');
        }
        inf.roles[key] = role.id;
      } else if (key === 'host' && !role.permissions.has(P.Administrator)) {
        await role.setPermissions([P.Administrator]).catch(() => warnings.push('Could not give the Host role Administrator (the bot lacks it).'));
      }
    }
    const me = g.members.me ?? await g.members.fetchMe();
    const top = me.roles.highest.position;
    const bad = Object.keys(ROLE_DEFS).filter((k) => (g.roles.cache.get(inf.roles[k])?.position ?? 0) >= top).map((k) => ROLE_DEFS[k].name);
    if (bad.length) throw new Error(`The bot's role must be ABOVE ${bad.join(', ')} in Server Settings → Roles, or it cannot assign them. Drag the bot's role up and run /setup-server again.`);
    return warnings;
  }

  /** The role a member should hold, from game state: Tank (alive), Jury (eliminated) or Spectator. Host and bots are left alone. */
  async applyRole(m) {
    const r = this.infra?.roles;
    if (!r?.tank || m.user.bot || m.roles.cache.has(r.host)) return;
    const p = this.engine.players.get(m.id);
    const want = p ? (p.alive ? r.tank : r.jury) : r.spectator;
    const have = [r.tank, r.jury, r.spectator].filter((id) => m.roles.cache.has(id));
    const drop = have.filter((id) => id !== want);
    const name = (id) => Object.keys(r).find((k) => r[k] === id) ?? id;
    if (drop.length) await m.roles.remove(drop, 'TTT role sync');
    if (!m.roles.cache.has(want)) {
      await m.roles.add(want, 'TTT role sync');
      this.engine.record('role.change', { uid: m.id, from: drop.map(name), to: name(want), reason: 'sync' });
    }
  }

  async onMemberAdd(m) { if (this.ready) await this.applyRole(m).catch((e) => this.error(e, 'member join role')); }

  /** Brings every member's role in line with the game state (also the one-time Spectator sweep). */
  async syncRoles() {
    if (!this.infra?.roles?.tank) return;
    if (this._rolesBusy) { this._rolesAgain = true; return; }
    this._rolesBusy = true;
    try {
      do {
        this._rolesAgain = false;
        if (!this._membersLoaded) { await this.guild.members.fetch(); this._membersLoaded = true; }
        for (const m of this.guild.members.cache.values()) {
          try { await this.applyRole(m); } catch (e) { this.error(e, `role sync ${m.id}`); }
        }
      } while (this._rolesAgain);
    } finally { this._rolesBusy = false; }
  }

  markJury() { this.juryDirty = true; }

  async juryWorker() { if (!this.juryDirty) return; this.juryDirty = false; await this.syncRoles(); }

  syncJury() { return this.syncRoles(); }
}
