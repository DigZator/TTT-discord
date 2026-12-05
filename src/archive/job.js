// Archive pipeline (pure state machine; every Discord/Notion call goes through the `io` adapter, so it is testable without either).
//
//   lock -> plan -> copy -> summary -> verify -> (Host confirms) -> clear -> reset -> done
//
// * The job is one JSON record, persisted after EVERY step (persist(job)), so a crash or restart resumes exactly where it stopped.
// * lock    the game channels become read-only; the previous permissions are kept so a cancel can restore them.
// * plan    the sources are listed and a boundary is fixed for each: the last message that exists at that moment. Only messages up to
//           the boundary are copied and counted, so a message the bot posts afterwards (its own progress log) cannot cause a mismatch.
// * copy    batches of up to 100 messages, oldest first, into one thread per source in #game-results. Each batch ends with a marker post
//           (see transcript.js): that is how a resumed copy knows whether the last batch landed, and how verification counts the destination.
// * verify  per source: messages up to the boundary in the source == messages copied == messages counted from the destination's markers.
//           Any difference stops the job with status "failed"; NOTHING has been deleted at that point.
// * clear   only after verification passed AND the Host confirmed. The originals are deleted source by source (progress persisted).
// * reset   the game state, roles, rooms and board go back to the lobby (the same reset as before); the server structure is rebuilt.
// A failure in any phase before "clear" deletes nothing. Cancel (before "clear") restores the permissions.
import { parseMarker, countFromMarkers, renderBatch } from './transcript.js';

export const PHASES = ['lock', 'plan', 'copy', 'summary', 'verify', 'await-clear', 'clear', 'reset', 'done'];
const big = (s) => BigInt(s);
export const idGt = (a, b) => big(a) > big(b);
export const idLe = (a, b) => big(a) <= big(b);

export function newJob({ id, game = '', startedAt, by = null, reason = '—' }) {
  return { id, rev: 0, game, startedAt, by, reason, status: 'running', phase: 'lock', error: null, sources: [], summaryThread: null, locked: false, confirmed: false, log: [] };
}

export class ArchiveRunner {
  /**
   * io: { lock, unlock, listSources, lastMessageId, ensureDest, fetchBatch, post, destTail, readMarkers, countSource, postSummary, postNote,
   *       clearSource, reset }  (see test/archive.test.mjs for a complete fake)
   * persist(job): called after every change.  onStep({ step, source, ok, detail }): audit record.  render: options for renderBatch.
   */
  constructor({ job, io, persist = () => {}, onStep = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), retries = 3, batchSize = 100, exclude = new Set(), render = {} }) {
    Object.assign(this, { job, io, persistFn: persist, onStep, sleep, retries, batchSize, exclude, render });
  }

  persist() { this.job.rev += 1; this.persistFn(this.job); }
  note(msg) { const j = this.job; j.log.push({ t: new Date().toISOString(), msg }); if (j.log.length > 200) j.log.splice(0, j.log.length - 200); }
  step(step, source, ok, detail) { this.onStep({ step, source, ok, detail }); }

  async retry(label, fn) {
    let last;
    for (let a = 0; a <= this.retries; a++) {
      try { return await fn(); } catch (e) { last = e; this.note(`${label}: ${e.message} (attempt ${a + 1})`); if (a < this.retries) await this.sleep(1000 * 2 ** a); }
    }
    throw last;
  }

  fail(phase, source, e) {
    const j = this.job; j.status = 'failed'; j.error = { phase, source: source ?? null, message: String(e?.message ?? e).slice(0, 400) };
    this.note(`FAILED in ${phase}${source ? ` (${source})` : ''}: ${j.error.message}`); this.step(phase, source, false, j.error.message); this.persist();
    return j;
  }

  /** Runs (or resumes) the job as far as it can go. Returns the job; job.status says why it stopped: waiting (for the Host's confirmation), failed, done. */
  async run() {
    const j = this.job;
    if (['done', 'cancelled'].includes(j.status)) return j;
    j.status = 'running'; j.error = null; this.persist();
    for (let guard = 0; guard < 20; guard++) {
      const phase = j.phase;
      try {
        if (phase === 'lock') await this.doLock();
        else if (phase === 'plan') await this.doPlan();
        else if (phase === 'copy') await this.doCopy();
        else if (phase === 'summary') await this.doSummary();
        else if (phase === 'verify') { if (!(await this.doVerify())) return j; }
        else if (phase === 'await-clear') { if (!j.confirmed) { j.status = 'waiting'; this.persist(); return j; } j.phase = 'clear'; this.persist(); }
        else if (phase === 'clear') await this.doClear();
        else if (phase === 'reset') await this.doReset();
        else if (phase === 'done') { j.status = 'done'; this.persist(); return j; }
      } catch (e) { return this.fail(phase, e.source, e); }
      if (j.status === 'failed') return j;
    }
    return j;
  }

  advance(to) { this.job.phase = to; this.persist(); }

  async doLock() {
    const j = this.job;
    if (!j.locked) { await this.retry('lock', () => this.io.lock(j)); j.locked = true; this.note('game channels locked (read-only)'); this.step('lock', null, true); }
    this.advance('plan');
  }

  async doPlan() {
    const j = this.job;
    if (!j.sources.length) {
      const list = await this.retry('list sources', () => this.io.listSources());
      for (const s of list) {
        const boundary = await this.retry(`boundary ${s.key}`, () => this.io.lastMessageId(s));
        j.sources.push({ ...s, boundary, dest: null, cursor: null, copied: 0, excluded: 0, uploaded: 0, listed: [], pending: null, copyDone: !boundary, verify: null, cleared: false, skip: s.skip ?? null });
      }
      this.note(`${j.sources.length} sources planned`); this.step('plan', null, true, `${j.sources.length} sources`);
    }
    this.advance('copy');
  }

  async doCopy() {
    const j = this.job;
    for (const src of j.sources) {
      if (src.copyDone || src.skip) continue;
      try { await this.copySource(src); } catch (e) { e.source = src.key; throw e; }
    }
    this.advance('summary');
  }

  async copySource(src) {
    const j = this.job;
    if (!src.dest) { src.dest = await this.retry(`dest ${src.key}`, () => this.io.ensureDest(j, src)); this.persist(); }
    if (src.pending) { // a crash can have happened between posting a batch and recording it
      const tail = parseMarker(await this.retry(`tail ${src.key}`, () => this.io.destTail(src.dest)));
      if (tail && tail.last === src.pending.last) { this.finishBatch(src, src.pending); this.note(`${src.key}: batch already in the destination, not repeated`); }
      else { src.pending.repeat = true; this.note(`${src.key}: resumed mid-batch; the destination may show part of it twice`); }
    }
    for (;;) {
      let msgs, keep, seen, rendered;
      if (src.pending?.repeat) { // re-send the interrupted batch with a note
        msgs = await this.retry(`fetch ${src.key}`, () => this.io.fetchBatch(src, src.cursor, this.batchSize, src.boundary));
        await this.retry(`post ${src.key}`, () => this.io.postNote(src.dest, '-# resumed after an interruption: the batch below may partly repeat the posts above'));
      } else msgs = await this.retry(`fetch ${src.key}`, () => this.io.fetchBatch(src, src.cursor, this.batchSize, src.boundary));
      if (!msgs.length) break;
      seen = msgs.at(-1).id; keep = msgs.filter((m) => !this.exclude.has(m.id));
      if (keep.length) {
        rendered = renderBatch(keep, this.render);
        src.pending = { last: keep.at(-1).id, seen, n: keep.length, excluded: msgs.length - keep.length, uploaded: rendered.uploaded, listed: rendered.listed.map((a) => `${a.name} (${a.size ?? '?'} B)`) };
        this.persist();
        for (const post of rendered.posts) await this.retry(`post ${src.key}`, () => this.io.post(src.dest, post));
      } else src.pending = { last: null, seen, n: 0, excluded: msgs.length, uploaded: 0, listed: [] };
      this.finishBatch(src, src.pending);
    }
    src.copyDone = true; this.persist();
    this.note(`${src.key}: ${src.copied} messages copied`); this.step('copy', src.key, true, `${src.copied} messages`);
  }

  finishBatch(src, p) {
    src.cursor = p.seen; src.copied += p.n; src.excluded += p.excluded ?? 0; src.uploaded += p.uploaded ?? 0;
    if (p.listed?.length) src.listed = [...src.listed, ...p.listed].slice(0, 200);
    src.pending = null; this.persist();
  }

  async doSummary() {
    const j = this.job;
    if (!j.summaryThread) { j.summaryThread = await this.retry('summary', () => this.io.postSummary(j)); this.persist(); this.step('summary', 'game-results', true); }
    this.advance('verify');
  }

  /** Returns true when every source verified. On a mismatch the job stops as failed and nothing is deleted. */
  async doVerify() {
    const j = this.job, bad = [];
    for (const src of j.sources) {
      if (src.skip) { src.verify = { ok: true, skipped: src.skip }; continue; }
      const counted = src.boundary ? await this.retry(`count ${src.key}`, () => this.io.countSource(src, src.boundary, this.exclude)) : 0;
      const marked = src.dest ? countFromMarkers(await this.retry(`markers ${src.key}`, () => this.io.readMarkers(src.dest))).n : 0;
      const ok = counted === src.copied && marked === src.copied && src.copyDone && !src.pending;
      src.verify = { ok, counted, copied: src.copied, marked };
      this.step('verify', src.key, ok, `source ${counted} · copied ${src.copied} · destination ${marked}`);
      if (!ok) bad.push(`${src.label}: source ${counted}, copied ${src.copied}, destination ${marked}`);
    }
    this.persist();
    if (bad.length) {
      this.fail('verify', null, new Error(`Message counts do not match, so nothing was deleted: ${bad.slice(0, 5).join('; ')}${bad.length > 5 ? ` … and ${bad.length - 5} more` : ''}`));
      return false;
    }
    await this.retry('verification note', () => this.io.postNote(j.summaryThread, `✅ Verified: ${j.sources.filter((s) => !s.skip).length} sources, ${j.sources.reduce((n, s) => n + s.copied, 0)} messages. Originals are still in place until the Host confirms.`));
    this.note('verification passed'); this.advance('await-clear');
    return true;
  }

  /** The Host looked at the archive and confirms deleting the originals. Only valid once verification passed. */
  confirmClear() {
    const j = this.job;
    if (j.phase !== 'await-clear' || !j.sources.every((s) => s.verify?.ok)) return { ok: false, msg: 'The archive is not verified yet, so the originals cannot be deleted.' };
    j.confirmed = true; this.persist(); return { ok: true };
  }

  async doClear() {
    const j = this.job;
    if (!j.sources.every((s) => s.verify?.ok)) throw new Error('refusing to delete: a source is not verified'); // belt and braces
    for (const src of j.sources) {
      if (src.cleared) continue;
      try { await this.retry(`clear ${src.key}`, () => this.io.clearSource(src)); } catch (e) { e.source = src.key; throw e; }
      src.cleared = true; this.persist(); this.step('clear', src.key, true);
    }
    this.advance('reset');
  }

  async doReset() {
    await this.retry('reset', () => this.io.reset(this.job));
    this.step('reset', null, true); this.note('server reset for the next game'); this.advance('done');
  }

  /** Stops the job and gives the channels their permissions back. Not possible once deletion has started. */
  async cancel() {
    const j = this.job;
    if (['clear', 'reset', 'done'].includes(j.phase) || j.sources.some((s) => s.cleared)) return { ok: false, msg: 'Deletion has already started; the archive cannot be cancelled.' };
    if (j.status === 'cancelled') return { ok: true };
    if (j.locked) { await this.retry('unlock', () => this.io.unlock(j)); j.locked = false; }
    j.status = 'cancelled'; this.note('cancelled by the Host; channels unlocked'); this.step('cancel', null, true); this.persist();
    return { ok: true };
  }
}
