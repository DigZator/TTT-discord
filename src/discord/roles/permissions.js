// Channel permission overwrites (role-based) for every channel and room.
import { OverwriteType, PermissionFlagsBits as P } from 'discord.js';

export class PermissionMethods {
  // ---------- permissions ----------
  _base() {
    const R = OverwriteType.Role, M = OverwriteType.Member;
    return {
      bot: { id: this.client.user.id, type: M, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks, P.ManageMessages, P.ManageThreads, P.CreatePublicThreads, P.SendMessagesInThreads] },
      host: { id: this.hostRoleId, type: R, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.ManageMessages, P.ManageThreads] },
    };
  }

  /** Role-based overwrite sets. @everyone sees nothing; every grant goes through a role. */
  buildOW() {
    const R = OverwriteType.Role, rid = this.infra.roles, everyone = this.guild.roles.everyone.id;
    const { bot, host } = this._base();
    const noThreads = [P.CreatePublicThreads, P.CreatePrivateThreads, P.SendMessagesInThreads];
    const view = [P.ViewChannel, P.ReadMessageHistory];
    const ro = (ids, allow, deny = []) => ids.map((id) => ({ id, type: R, allow, deny }));
    const nothing = { id: everyone, type: R, deny: [P.ViewChannel] };
    const hidden = [nothing, host, bot];
    return {
      hidden,
      readOnly: [nothing, ...ro([rid.tank, rid.jury, rid.spectator], view, [P.SendMessages, ...noThreads]), host, bot],
      chat: [nothing, ...ro([rid.tank, rid.jury], [...view, P.SendMessages], noThreads),
        ...ro([rid.spectator], view, [P.SendMessages, ...noThreads]), host, bot],
      // Hidden from everyone but the Host until the map is released (inf.allianceOpen).
      alliance: this.infra.allianceOpen
        ? [nothing, ...ro([rid.tank, rid.jury], [...view, P.CreatePrivateThreads, P.SendMessagesInThreads], [P.SendMessages, P.CreatePublicThreads]), host, bot]
        : hidden,
      jury: [nothing, ...ro([rid.jury], [...view, P.SendMessages, P.AttachFiles]), host, bot],
    };
  }

  async setAllianceOpen(open) {
    this.infra.allianceOpen = !!open; this.saveInfra();
    const ch = await this.chan('alliance'); if (ch) await ch.permissionOverwrites.set(this.buildOW().alliance);
  }

  async _memberAllow(uid, allow) { // only add an overwrite if the user is still in the server (a stale id would fail the whole call)
    return (await this.guild.members.fetch(uid).catch(() => null)) ? [{ id: uid, type: OverwriteType.Member, allow }] : [];
  }

  async _roomOv(uid) {
    const { bot, host } = this._base();
    return [{ id: this.guild.roles.everyone.id, type: OverwriteType.Role, deny: [P.ViewChannel] }, host, bot,
      ...(uid ? await this._memberAllow(uid, [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.SendMessagesInThreads]) : [])];
  }
}
