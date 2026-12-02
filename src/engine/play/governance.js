// World Peace declaration and the jury vote.
import { PEACE_MAX_TANKS } from '../constants.js';
import { ok, fail } from '../util.js';

export class GovernanceMethods {
  declarePeace(uid) {
    return this._act(uid, async (p) => {
      const st = this.state;
      if (this.living().length > PEACE_MAX_TANKS) return fail(`World Peace needs ${PEACE_MAX_TANKS} or fewer tanks left.`);
      if (st.peaceUsed) return fail('World Peace was already declared this game.');
      st.peaceUsed = true; st.peaceActive = true; st.peaceAt = this.now().toISO(); st.peaceBy = p.id;
      this._log('peace', p.name);
      this.hooks.touchAll?.();
      await this.announce(`☮️ **${p.name} has declared world peace.** It holds if no successful attack occurs in the next 72 hours.`);
      return ok('Peace declared.');
    });
  }

  vote(uid, tid) {
    return this.lock.run(async () => {
      await this._tick();
      const st = this.state;
      if (st.status !== 'active') return fail(this._notActiveMsg());
      if (st.paused) return fail('The game is paused by the host.');
      const p = this.players.get(uid);
      if (!p || p.alive) return fail('Only eliminated players can vote.');
      if (!st.voteOpen) return fail(`Voting is closed until ${this.startText()}.`);
      const t = this.players.get(tid);
      if (!t || !t.alive) return fail('You can only vote for a living tank (this did not use your vote).');
      const round = (this.votes[st.round] ??= {});
      if (round[uid]) return fail('You already voted this round; votes are final.');
      round[uid] = tid; this.store.addVote(st.round, uid, tid);
      return ok(`⚖️ Vote cast for **${t.name}**. It is final for this round.`);
    });
  }
}
