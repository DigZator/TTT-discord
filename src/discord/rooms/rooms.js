// Player rooms: assigning, freeing and wiping them.
import { sleep } from '../util.js';

export class RoomMethods {
  // ---------- rooms ----------
  room(n) { return this.infra.rooms[n - 1]; }

  roomOf(uid) { return this.infra.rooms.find((r) => r?.uid === uid); }

  roomOfThread(id) { return this.infra.rooms.find((r) => r?.thread === id); }

  async assignRoom(n, uid) { // also used to re-grant access to a returning player
    const rec = this.room(n); rec.uid = uid;
    const ch = await this.guild.channels.fetch(rec.channel);
    await ch.permissionOverwrites.set(await this._roomOv(uid));
    try { await this.ensureDashThread(n); } catch (e) { this.error(e, `dashboard thread of room ${n}`); } // CF-11: the dashboard exists from /join (a failure is repaired later)
    this.saveInfra(); this.markJury(); this.touch(uid, true);
    this.queueRename(n); this.queueProfile(n);
    this.art.load(uid).then(() => { this.boardForce = true; });
  }

  async assignFreeRoom(uid) {
    const rec = this.infra.rooms.find((r) => r && !r.uid); if (!rec) return null;
    await this.assignRoom(rec.n, uid); return rec;
  }

  /** Frees a slot. The room is wiped and its dashboard thread deleted, unless the tank is only changing hands (keepThread). */
  async unassignRoom(n, { keepThread = false } = {}) {
    const rec = this.room(n), old = rec.uid; rec.uid = null;
    const ch = rec.channel ? await this.guild.channels.fetch(rec.channel).catch(() => null) : null; // null: deleted by the archive
    await ch?.permissionOverwrites.set(await this._roomOv(null));
    if (rec.thread) {
      const th = await this.guild.channels.fetch(rec.thread).catch(() => null);
      if (keepThread) { if (old) await th?.members.remove(old).catch(() => {}); }
      else { await th?.delete('TTT slot freed').catch(() => {}); rec.thread = null; rec.dash = null; }
    }
    if (!keepThread) { rec.profile = null; rec.theme = null; await this.purgeRoom(ch); } // the next occupant must not see this player's history
    this.saveInfra(); this.queueRename(n);
    return old;
  }

  async purgeRoom(ch) {
    if (!ch) return;
    for (let k = 0; k < 20; k++) {
      const msgs = await ch.messages.fetch({ limit: 100 }).catch(() => null);
      if (!msgs?.size) return;
      const del = await ch.bulkDelete(msgs, true).catch(() => null);
      if (!del || del.size === 0) { for (const m of msgs.values()) { await m.delete().catch(() => {}); await sleep(300); } return; } // older than 14 days
    }
  }
}
