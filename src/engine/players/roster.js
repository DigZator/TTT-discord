// Roster: joining, tank names, replacing and removing players.
import { START_HEARTS, START_AP } from '../constants.js';
import { ok, fail } from '../util.js';
import { skeleton, mixedScript, isReserved } from './names.js';

export class RosterMethods {
  // ---------- lobby ----------
  // username = the Discord account name (public: shown in the join announcement and the killfeed identity message).
  // slot     = the player's room number; it fixes the tank colour and is recorded in the join event for replays.
  // name     = the public tank name: the chosen tank name, or the username until one is chosen.
  join(uid, username, slot = null) {
    return this.lock.run(async () => {
      if (this.state.status !== 'lobby') return fail('The game has already started.');
      if (this.players.has(uid)) return fail('You already joined.');
      if (this.players.size >= this.maxPlayers) return fail('The game is full.');
      const name = this._uniqueName(username);
      const p = { id: uid, name, username, tankName: null, artMsgId: null, x: null, y: null, hearts: START_HEARTS, ap: START_AP, invested: 0,
        alive: true, active: false, placement: null, seq: null, pageId: null };
      await this.store.createPlayer(p);
      this.players.set(uid, p);
      this._event('player.join', { uid, username, slot });
      return ok(`✅ You joined the game (${this.players.size}/${this.maxPlayers}). Your public name is **${name}**; change it in your room.`);
    });
  }

  _nameTaken(name, exceptId) { const l = skeleton(name); return [...this.players.values()].some((p) => p.id !== exceptId && skeleton(p.name) === l); }

  /** ID-08: another player's Discord account name, or a look-alike of it (account names are public, so a copy would impersonate them). */
  _impersonates(name, exceptId) { const l = skeleton(name); return [...this.players.values()].some((p) => p.id !== exceptId && p.username && skeleton(p.username) === l); }

  _uniqueName(base, exceptId) { let n = base, k = 2; while (this._nameTaken(n, exceptId)) n = `${base}-${k++}`; return n; }

  /** Sets (or, with an empty value, resets) the public tank name. Names are never locked (they can change at any time). */

  setTankName(uid, raw, { host = false } = {}) {
    return this.lock.run(async () => {
      const p = this.players.get(uid);
      if (!p) return fail('That player is not in the game.');
      const clean = String(raw ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
      let name, tankName;
      if (!clean) { tankName = null; name = this._uniqueName(p.username ?? p.name, uid); }
      else {
        if (clean.length < 3 || clean.length > 16) return fail('A tank name must be 3–16 characters.');
        if (!/^[\p{L}\p{N}][\p{L}\p{N} _.'-]*$/u.test(clean)) return fail('Use letters, numbers, spaces and . _ - \' only, and start with a letter or number.');
        if (!host && mixedScript(clean)) return fail('Do not mix Latin letters with Cyrillic or Greek ones in one name (look-alike characters).');
        if (!host && isReserved(clean)) return fail('That name could be mistaken for the Host, the bot or a server channel. Pick another name.');
        if (!host && /^[a-p]1[0-6]$/i.test(clean)) // tiles A10–P16; shorter names already fail the length rule
          return fail('A name that looks like a map tile (such as C12) would be confusing in commands. Pick another name.');
        if (this._nameTaken(clean, uid)) return fail(`**${clean}** is already taken, or looks too much like another tank's name. Pick another name.`);
        if (!host && this._impersonates(clean, uid)) return fail("That name is too close to another player's account name. Pick another name.");
        tankName = name = clean;
      }
      const old = p.name; p.tankName = tankName; p.name = name;
      this._event('name.change', { uid, old, name, tankName, host });
      this._save(p); this._log('tank-name', `${old} → ${name} (${p.username ?? '?'} ${uid})${host ? ' [by host]' : ''}`);
      this.hooks.renamed?.(uid);
      return ok(tankName ? `✅ Your tank is now called **${name}**.` : `✅ Tank name reset to **${name}**.`);
    });
  }

  setArtMsg(uid, id) { const p = this.players.get(uid); if (!p) return; p.artMsgId = id; this._save(p); }

  replacePlayer(oldId, newId, newUsername) {
    return this.lock.run(async () => {
      const p = this.players.get(oldId), st = this.state;
      if (!p) return fail('That slot has no player.');
      if (this.players.has(newId)) return fail('That user already has a tank.');
      this.players.delete(oldId); p.id = newId; p.username = newUsername; this.players.set(newId, p);
      if (!p.tankName) p.name = this._uniqueName(newUsername, newId); // a chosen tank name stays with the tank
      for (const rv of Object.values(this.votes)) {
        const moved = Object.entries(rv).map(([v, t]) => [v === oldId ? newId : v, t === oldId ? newId : t]);
        for (const k of Object.keys(rv)) delete rv[k];
        for (const [v, t] of moved) rv[v] = t;
      }
      this.store.replaceVoteId?.(oldId, newId);
      if (st.pendingBonus && oldId in st.pendingBonus) { st.pendingBonus[newId] = st.pendingBonus[oldId]; delete st.pendingBonus[oldId]; }
      if (st.peaceBy === oldId) st.peaceBy = newId;
      this._save(p); this._saveState(); this.hooks.jury?.();
      this._event('player.replace', { from: oldId, to: newId, username: newUsername });
      return ok(`Replaced with **${newUsername}**; the tank's state was kept.`);
    });
  }

  removePlayer(uid) {
    return this.lock.run(async () => {
      const p = this.players.get(uid);
      if (!p) return fail('That slot has no player.');
      if (this.isPre()) { // nobody has acted yet: the player is simply dropped and the slot freed
        this.players.delete(uid); this.store.archivePlayer(p); this.hooks.jury?.();
        this._event('player.remove', { uid, mode: 'dropped' });
        return ok(`Removed **${p.name}** before the game started.`);
      }
      if (p.alive) {
        this._eliminate(p, this.living().length - 1, 'removed');
        await this.announce(`🚫 **${p.name} was removed from the game by the host.**`);
        await this._checkSolo();
      }
      return ok(`Removed **${p.name}** (their tank is eliminated).`);
    });
  }
}
