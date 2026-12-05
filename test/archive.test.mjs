// Archive pipeline: lock -> plan -> copy -> summary -> verify -> (Host confirms) -> clear -> reset. A fake adapter stands in for Discord.
import './strict.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ArchiveRunner, newJob } from '../src/archive/job.js';
import { renderBatch, renderMessage, parseMarker, marker, countFromMarkers, plain } from '../src/archive/transcript.js';

const msg = (id, extra = {}) => ({ id: String(id), ts: '2026-12-08T12:00:00.000Z', author: { id: 'a', name: 'Ann' }, content: `message ${id}`, attachments: [], embeds: [], ...extra });
const make = (n, from = 1, extra = () => ({})) => Array.from({ length: n }, (_, i) => msg(from + i, extra(from + i)));

class FakeIO {
  constructor(channels, { skip = {} } = {}) { this.src = channels; this.dest = new Map(); this.calls = []; this.skip = skip; this.fail = {}; this.posts = 0; }
  has(name) { return this.calls.includes(name); }
  async lock() { this.calls.push('lock'); }
  async unlock() { this.calls.push('unlock'); }
  async listSources() { return Object.keys(this.src).map((key) => ({ key, label: key, kind: 'channel', channelId: key, skip: this.skip[key] })); }
  async lastMessageId(s) { return this.src[s.key].at(-1)?.id ?? null; }
  async ensureDest(_, s) { this.calls.push(`dest:${s.key}`); this.dest.set(`d:${s.key}`, []); return `d:${s.key}`; }
  async fetchBatch(s, after, limit, boundary) { return this.src[s.key].filter((m) => (after == null || BigInt(m.id) > BigInt(after)) && BigInt(m.id) <= BigInt(boundary)).slice(0, limit); }
  async post(d, p) { if (this.fail.post?.(p)) { if (this.fail.keep) this.dest.get(d).push(p.content); throw new Error('boom'); } this.posts++; if (!this.drop?.(p)) this.dest.get(d).push(p.content); }
  async postNote(d, t) { (this.dest.get(d) ?? this.dest.set(d, []).get(d)).push(t); }
  async destTail(d) { return this.dest.get(d).at(-1) ?? null; }
  async readMarkers(d) { return this.dest.get(d).filter((t) => parseMarker(t)); }
  async countSource(s, boundary, exclude) { return this.src[s.key].filter((m) => BigInt(m.id) <= BigInt(boundary) && !exclude.has(m.id)).length; }
  async postSummary() { if (this.fail.summary) throw new Error('summary failed'); this.calls.push('summary'); return 'summary-thread'; }
  async clearSource(s) { if (this.fail.clear === s.key) throw new Error('cannot delete'); this.calls.push(`clear:${s.key}`); }
  async reset() { this.calls.push('reset'); }
}
const runner = (io, job, opts = {}) => new ArchiveRunner({ job, io, sleep: async () => {}, retries: 0, ...opts, persist: opts.persist ?? (() => {}) });
const job0 = () => newJob({ id: 'j1', startedAt: '2026-12-09T00:00:00Z' });
const reload = (j) => JSON.parse(JSON.stringify(j)); // what a restart sees: only the persisted record

test('happy path: every message is copied in batches, verified, and nothing is deleted until the Host confirms', async () => {
  const io = new FakeIO({ world: make(250), killfeed: make(3, 1000), empty: [] });
  const r = runner(io, job0()); const j = await r.run();
  assert.equal(j.status, 'waiting'); assert.equal(j.phase, 'await-clear');
  assert.deepEqual(j.sources.map((s) => [s.key, s.copied]), [['world', 250], ['killfeed', 3], ['empty', 0]]);
  assert.equal(countFromMarkers(io.dest.get('d:world').filter((t) => parseMarker(t))).n, 250);
  assert.ok(j.sources.every((s) => s.verify.ok));
  assert.equal(io.calls.some((c) => c.startsWith('clear:')), false, 'originals are untouched while waiting');
  assert.equal(io.has('reset'), false);
  assert.equal((await runner(io, j).run()).status, 'waiting', 'running again does not skip the confirmation');
  assert.ok(r.confirmClear().ok); await r.run();
  assert.equal(j.status, 'done'); assert.deepEqual(io.calls.filter((c) => c.startsWith('clear:')), ['clear:world', 'clear:killfeed', 'clear:empty']);
  assert.equal(io.calls.at(-1), 'reset', 'reset comes last');
  assert.ok(io.calls.indexOf('summary') < io.calls.indexOf('clear:world'));
});

test('the Host cannot confirm before verification, and deletion refuses unverified sources', async () => {
  const io = new FakeIO({ a: make(3) }); const r = runner(io, job0());
  assert.equal(r.confirmClear().ok, false);
  const j = await r.run(); j.sources[0].verify.ok = false;
  assert.equal(r.confirmClear().ok, false);
  j.sources[0].verify.ok = true; j.confirmed = true; j.phase = 'clear'; j.sources[0].verify.ok = false;
  assert.equal((await r.run()).status, 'failed'); assert.equal(io.calls.some((c) => c.startsWith('clear:')), false);
});

test('only messages up to the boundary count: messages that arrive after the plan are ignored and verification still passes', async () => {
  const io = new FakeIO({ log: make(5) });
  const real = io.listSources.bind(io); let injected = false;
  io.lastMessageId = async (s) => { const id = io.src[s.key].at(-1)?.id ?? null; if (!injected) { injected = true; io.src[s.key].push(msg(99, { content: 'the bot logs its progress' })); } return id; };
  const j = await runner(io, job0()).run();
  assert.equal(j.sources[0].copied, 5); assert.ok(j.sources[0].verify.ok); assert.equal(j.status, 'waiting');
});

test('temporary art copies are excluded from the copy and from the count', async () => {
  const io = new FakeIO({ logger: make(10) });
  const j = await runner(io, job0(), { exclude: new Set(['3', '4']) }).run();
  assert.equal(j.sources[0].copied, 8); assert.equal(j.sources[0].excluded, 2); assert.ok(j.sources[0].verify.ok);
  assert.ok(!io.dest.get('d:logger').join('\n').includes('message 3'), 'the art message is not in the transcript');
  const all = new FakeIO({ logger: make(4) }); const j2 = await runner(all, job0(), { exclude: new Set(['1', '2', '3', '4']) }).run();
  assert.equal(j2.sources[0].copied, 0); assert.ok(j2.sources[0].verify.ok, 'a source whose messages are all excluded verifies');
});

test('a mismatch stops the job as failed and nothing is deleted; the Host cannot force it', async () => {
  const io = new FakeIO({ world: make(120) }); io.drop = (p) => !!parseMarker(p.content) && p.content.includes('last 100'); // one marker post is lost
  const r = runner(io, job0()), j = await r.run();
  assert.equal(j.status, 'failed'); assert.equal(j.error.phase, 'verify'); assert.match(j.error.message, /nothing was deleted/);
  assert.match(j.error.message, /world: source 120, copied 120, destination 20/);
  assert.equal(io.calls.some((c) => c.startsWith('clear:') || c === 'reset'), false);
  assert.equal(r.confirmClear().ok, false);
});

test('a failure before verification (summary) deletes nothing, and a resume finishes the job', async () => {
  const io = new FakeIO({ a: make(4), b: make(2) }); io.fail.summary = true;
  const j = await runner(io, job0()).run();
  assert.equal(j.status, 'failed'); assert.equal(j.error.phase, 'summary'); assert.equal(io.calls.some((c) => c.startsWith('clear:')), false);
  io.fail.summary = false; const j2 = await runner(io, reload(j)).run();
  assert.equal(j2.status, 'waiting'); assert.equal(j2.sources[0].copied, 4); assert.equal(io.posts, 4, 'one content post and one marker per source, nothing copied twice');
});

test('a crash after a batch landed but before it was recorded does not repeat the batch', async () => {
  const io = new FakeIO({ world: make(150) }); let n = 0;
  io.fail.post = (p) => parseMarker(p.content) && ++n === 1; io.fail.keep = true; // the first marker is posted, then the bot "crashes"
  const j = await runner(io, job0()).run();
  assert.equal(j.status, 'failed'); assert.ok(j.sources[0].pending, 'the batch was in flight');
  io.fail.post = null; const j2 = await runner(io, reload(j)).run();
  assert.equal(j2.status, 'waiting'); assert.equal(j2.sources[0].copied, 150);
  assert.equal(io.dest.get('d:world').filter((t) => parseMarker(t)).length, 2, 'two batches, none twice');
  assert.ok(!io.dest.get('d:world').some((t) => /resumed after an interruption/.test(t)), 'no repeat note was needed');
});

test('a crash in the middle of a batch repeats it with a visible note, and the counts still verify', async () => {
  const io = new FakeIO({ world: make(40, 1, (i) => ({ content: 'x'.repeat(900) })) }); let n = 0; // several posts per batch
  io.fail.post = () => ++n === 2; io.fail.keep = false;
  const j = await runner(io, job0()).run();
  assert.equal(j.status, 'failed'); assert.ok(j.sources[0].pending);
  io.fail.post = null; const j2 = await runner(io, reload(j)).run();
  assert.equal(j2.status, 'waiting'); assert.ok(j2.sources[0].verify.ok, 'markers count messages, so a partial repeat cannot inflate the count');
  assert.ok(io.dest.get('d:world').some((t) => /resumed after an interruption/.test(t)));
});

test('transient errors are retried with a growing delay', async () => {
  const io = new FakeIO({ a: make(2) }); const waits = []; let n = 0; const real = io.fetchBatch.bind(io);
  io.fetchBatch = async (...a) => { if (++n <= 2) throw new Error('rate limited'); return real(...a); };
  const j = await runner(io, job0(), { retries: 3, sleep: async (ms) => waits.push(ms) }).run();
  assert.equal(j.status, 'waiting'); assert.deepEqual(waits, [1000, 2000]);
});

test('progress is persisted after every step, so a restart resumes from the record alone', async () => {
  const io = new FakeIO({ a: make(250), b: make(10) }); const saved = [];
  const j = await runner(io, job0(), { persist: (x) => saved.push(JSON.stringify(x)) }).run();
  assert.ok(saved.length > 8); assert.deepEqual(saved.map((s) => JSON.parse(s).rev), saved.map((_, i) => i + 1), 'rev counts every write');
  // restart after the first batch of "a": rebuild a runner from that stored record and finish
  const mid = JSON.parse(saved.find((s) => { const x = JSON.parse(s); return x.phase === 'copy' && x.sources[0]?.copied === 100 && !x.sources[0].pending; }));
  const io2 = new FakeIO({ a: make(250), b: make(10) }); io2.dest = new Map([['d:a', io.dest.get('d:a').slice(0, 2)]]);
  const done = await runner(io2, mid).run(); assert.equal(done.sources[0].copied, 250);
});

test('cancel restores the channels before deletion; after deletion started it is refused', async () => {
  const io = new FakeIO({ a: make(2) }); const r = runner(io, job0()); await r.run();
  assert.ok((await r.cancel()).ok); assert.equal(io.has('unlock'), true); assert.equal(r.job.status, 'cancelled'); assert.equal(r.job.locked, false);
  assert.equal((await r.run()).status, 'cancelled', 'a cancelled job stays cancelled');

  const io2 = new FakeIO({ a: make(2), b: make(2) }); io2.fail.clear = 'b'; const r2 = runner(io2, job0()); await r2.run(); r2.confirmClear();
  const j = await r2.run(); assert.equal(j.status, 'failed'); assert.equal(j.error.phase, 'clear'); assert.equal(j.error.source, 'b');
  assert.equal((await r2.cancel()).ok, false, 'one source is already deleted');
  io2.fail.clear = null; const j2 = await runner(io2, reload(j)).run();
  assert.equal(j2.status, 'done'); assert.deepEqual(io2.calls.filter((c) => c.startsWith('clear:')), ['clear:a', 'clear:b'], 'a was not deleted twice');
});

test('skipped sources (bot artifact threads) are listed but neither copied nor counted', async () => {
  const io = new FakeIO({ chat: make(3), backups: make(9) }, { skip: { backups: 'bot artifact thread: backups are in the summary' } });
  const j = await runner(io, job0()).run();
  assert.equal(j.sources.find((s) => s.key === 'backups').copied, 0); assert.equal(io.has('dest:backups'), false); assert.equal(j.status, 'waiting');
});

test('transcript: mentions are neutered, long messages split, files and big files handled, markers round-trip', () => {
  assert.equal(plain('<@5> hi @everyone <#9>', new Map([['5', 'Bob'], ['c9', 'world']])), '@Bob hi @\u200beveryone #world');
  const long = msg(1, { content: Array.from({ length: 60 }, (_, i) => `line ${i} ${'y'.repeat(60)}`).join('\n') });
  const b = renderBatch([long, msg(2, { attachments: [{ name: 'a.png', url: 'u', size: 10 }, { name: 'huge.bin', url: 'u', size: 50e6 }] })]);
  assert.ok(b.posts.length >= 3); assert.ok(b.posts.every((p) => p.content.length <= 2000));
  assert.equal(b.uploaded, 1); assert.equal(b.listed.length, 1); assert.match(b.posts.map((p) => p.content).join('\n'), /huge\.bin .* not re-uploaded/);
  assert.deepEqual(parseMarker(b.posts.at(-1).content), { n: 2, last: '2' }); assert.deepEqual(parseMarker(marker(1, '77')), { n: 1, last: '77' });
  assert.equal(parseMarker('hello'), null);
  const many = renderBatch([msg(1, { attachments: Array.from({ length: 12 }, (_, i) => ({ name: `f${i}`, url: 'u', size: 1 })) })]);
  assert.ok(many.posts.every((p) => p.files.length <= 10), 'at most 10 files per post');
  assert.match(renderMessage(msg(3, { embeds: [{ title: 'T', description: 'D', fields: [{ name: 'k', value: 'v' }] }] })).lines.join('\n'), /T \| D \| k: v/);
});
