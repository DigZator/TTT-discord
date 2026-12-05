// Notion persistence. Live state is in memory; every change is written through by one
// background worker (Notion allows ~3 requests/second).
import { Client } from '@notionhq/client';
import fs from 'node:fs';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const title = (v) => ({ title: [{ text: { content: String(v).slice(0, 200) } }] });
const text = (v) => {
  const s = String(v), parts = [];
  for (let i = 0; i < Math.max(s.length, 1); i += 1900) parts.push({ text: { content: s.slice(i, i + 1900) } });
  return { rich_text: parts };
};
const txt = (p) => (p.title || p.rich_text || []).map((x) => x.plain_text).join('');

export class Store {
  constructor() {
    this.n = new Client({ auth: process.env.NOTION_TOKEN, notionVersion: '2022-06-28' });
    this.db = {
      players: process.env.NOTION_DB_PLAYERS, votes: process.env.NOTION_DB_VOTES,
      game: process.env.NOTION_DB_GAME, scores: process.env.NOTION_DB_SCORES, log: process.env.NOTION_DB_LOG,
      events: process.env.NOTION_DB_EVENTS, // optional: without it the event log lives in the local file only
    };
    this.eventDir = process.env.EVENT_LOG_DIR || 'data';
    this.eventFile = path.join(this.eventDir, 'events-current.jsonl');
    this.statePage = null; this.infraPage = null; this.lastError = null; this.extraProps = false;
    this.jobs = []; this.pending = new Set(); this.running = false;
    this.onScoresSaved = null; // set by the Discord layer: called after the last queued score write
  }

  // ---------- worker ----------
  _enqueue(key, fn) {
    if (key && this.pending.has(key)) return; // job reads live data when it runs, so coalescing is safe
    if (key) this.pending.add(key);
    this.jobs.push({ key, fn });
    this._drain();
  }
  async _drain() {
    if (this.running) return;
    this.running = true;
    while (this.jobs.length) {
      const job = this.jobs.shift(), { key, fn } = job;
      if (key) this.pending.delete(key);
      let done = false;
      for (let a = 0; a < 5 && !done; a++) {
        try { await fn(); done = true; }
        catch (e) { this.lastError = e.message; console.warn(`Notion write failed (${e.message}), retry ${a + 1}`); await sleep(1000 + a * 2000); }
      }
      if (!done) { // requeue at the back a few times (outage) instead of losing the write
        const round = (job.round ?? 0) + 1;
        if (round <= 3) { if (key) this.pending.add(key); this.jobs.push({ key, fn, round }); await sleep(10000); }
        else console.error(`Notion write permanently failed${key ? ` (${key})` : ''}: ${this.lastError}`);
      }
      await sleep(350);
    }
    this.running = false;
  }
  async _queryAll(database_id, extra = {}) {
    const out = []; let cursor;
    do {
      const r = await this.n.databases.query({ database_id, page_size: 100, start_cursor: cursor, ...extra });
      out.push(...r.results); cursor = r.has_more ? r.next_cursor : undefined;
    } while (cursor);
    return out;
  }

  // ---------- load ----------
  async load() {
    const meta = await this.n.databases.retrieve({ database_id: this.db.players });
    this.extraProps = ['TankName', 'Username', 'ArtMessageId'].every((k) => k in meta.properties);
    if (!this.extraProps) console.warn('⚠️ Players database has no TankName/Username/ArtMessageId columns. Run: npm run migrate-notion');
    const players = (await this._queryAll(this.db.players)).filter((pg) => !pg.archived).map((pg) => {
      const p = pg.properties;
      return {
        pageId: pg.id, name: txt(p.Name), id: txt(p.DiscordId), x: p.X.number, y: p.Y.number,
        hearts: p.Hearts.number ?? 0, ap: p.AP.number ?? 0, invested: p.Invested.number ?? 0,
        alive: p.Alive.checkbox, active: p.Active.checkbox, placement: p.Placement.number, seq: p.Seq.number,
        tankName: p.TankName ? txt(p.TankName) || null : null, username: p.Username ? txt(p.Username) || null : null,
        artMsgId: p.ArtMessageId ? txt(p.ArtMessageId) || null : null,
      };
    });
    const votes = {};
    for (const pg of await this._queryAll(this.db.votes)) {
      const p = pg.properties, rnd = p.Round.number;
      (votes[rnd] ??= {})[txt(p.Voter)] = txt(p.Target);
    }
    let state = null, infra = null;
    for (const pg of await this._queryAll(this.db.game)) {
      const key = txt(pg.properties.Key), val = txt(pg.properties.Value);
      if (key === 'state') { this.statePage = pg.id; state = JSON.parse(val); }
      else if (key === 'infra') { this.infraPage = pg.id; infra = JSON.parse(val); }
    }
    return { players, votes, state, infra };
  }

  // ---------- players ----------
  _pprops(p) {
    return {
      Name: title(p.name), DiscordId: text(p.id), X: { number: p.x }, Y: { number: p.y },
      Hearts: { number: p.hearts }, AP: { number: p.ap }, Invested: { number: p.invested },
      Alive: { checkbox: p.alive }, Active: { checkbox: p.active },
      Placement: { number: p.placement }, Seq: { number: p.seq },
      ...(this.extraProps ? { TankName: text(p.tankName ?? ''), Username: text(p.username ?? ''), ArtMessageId: text(p.artMsgId ?? '') } : {}),
    };
  }
  async createPlayer(p) {
    const pg = await this.n.pages.create({ parent: { database_id: this.db.players }, properties: this._pprops(p) });
    p.pageId = pg.id;
  }
  savePlayer(p) {
    this._enqueue(`p${p.id}`, async () => {
      if (!p.pageId) return this.createPlayer(p);
      await this.n.pages.update({ page_id: p.pageId, properties: this._pprops(p) });
    });
  }

  // ---------- event log ----------
  // Primary copy: an append-only local file written synchronously (survives a crash with Notion writes still queued).
  // Mirror: one Notion row per event through the normal write queue.
  appendEvent(ev) {
    try { fs.mkdirSync(this.eventDir, { recursive: true }); fs.appendFileSync(this.eventFile, JSON.stringify(ev) + '\n'); }
    catch (e) { this.lastError = `event file: ${e.message}`; console.warn('Could not write the local event file:', e.message); }
    if (!this.db.events) return;
    this._enqueue(null, () => this.n.pages.create({
      parent: { database_id: this.db.events },
      properties: { Seq: title(String(ev.seq).padStart(6, '0')), Type: text(ev.type), Day: { number: ev.day ?? 0 }, Data: text(JSON.stringify(ev)) },
    }));
  }
  /** Notion events + the local file, merged by seq (the file covers writes Notion never received). */
  async loadEvents() {
    const bySeq = new Map();
    if (this.db.events) {
      try {
        for (const pg of await this._queryAll(this.db.events, { sorts: [{ property: 'Seq', direction: 'ascending' }] })) {
          if (pg.archived) continue;
          try { const ev = JSON.parse(txt(pg.properties.Data)); bySeq.set(ev.seq, ev); } catch { console.warn('Unreadable event row skipped:', pg.id); }
        }
      } catch (e) { console.warn('Could not read the Notion events database:', e.message); }
    }
    try {
      if (fs.existsSync(this.eventFile))
        for (const line of fs.readFileSync(this.eventFile, 'utf8').split('\n')) {
          if (!line.trim()) continue;
          try { const ev = JSON.parse(line); if (!bySeq.has(ev.seq)) bySeq.set(ev.seq, ev); } catch { /* torn last line after a crash */ }
        }
    } catch (e) { console.warn('Could not read the local event file:', e.message); }
    return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  }

  // ---------- state / votes / log ----------
  saveState(state) {
    this._enqueue('state', async () => {
      const properties = { Key: title('state'), Value: text(JSON.stringify(typeof state === 'function' ? state() : state)) };
      if (this.statePage) await this.n.pages.update({ page_id: this.statePage, properties });
      else this.statePage = (await this.n.pages.create({ parent: { database_id: this.db.game }, properties })).id;
    });
  }
  // Archive job progress: a local file (synchronous, survives a Notion outage) plus a Notion row; the higher rev wins on load.
  saveArchiveJob(job) {
    try { fs.mkdirSync(this.eventDir, { recursive: true }); fs.writeFileSync(path.join(this.eventDir, 'archive-job.json'), JSON.stringify(job)); } catch (e) { console.warn('Could not write the archive job file:', e.message); }
    this._enqueue('archive', async () => {
      const properties = { Key: title('archive'), Value: text(JSON.stringify(this._archiveLive ?? job)) };
      if (this.archivePage) await this.n.pages.update({ page_id: this.archivePage, properties });
      else this.archivePage = (await this.n.pages.create({ parent: { database_id: this.db.game }, properties })).id;
    });
    this._archiveLive = job;
  }
  async readArchiveJob() {
    let local = null, remote = null;
    try { local = JSON.parse(fs.readFileSync(path.join(this.eventDir, 'archive-job.json'), 'utf8')); } catch { /* none */ }
    try { for (const pg of await this._queryAll(this.db.game)) if (txt(pg.properties.Key) === 'archive' && !pg.archived) { this.archivePage = pg.id; remote = JSON.parse(txt(pg.properties.Value)); } } catch (e) { console.warn('Could not read the archive job from Notion:', e.message); }
    return [local, remote].filter(Boolean).sort((a, b) => (b.rev ?? 0) - (a.rev ?? 0))[0] ?? null;
  }
  saveInfra(infra) {
    this._enqueue('infra', async () => {
      const properties = { Key: title('infra'), Value: text(JSON.stringify(infra)) };
      if (this.infraPage) await this.n.pages.update({ page_id: this.infraPage, properties });
      else this.infraPage = (await this.n.pages.create({ parent: { database_id: this.db.game }, properties })).id;
    });
  }
  archivePlayer(p) { // lobby removal: drop the player's row
    if (p.pageId) this._enqueue(null, () => this.n.pages.update({ page_id: p.pageId, archived: true }));
  }
  addVote(round, voter, target) {
    this._enqueue(null, () => this.n.pages.create({
      parent: { database_id: this.db.votes },
      properties: { Voter: title(voter), Round: { number: round }, Target: text(target) },
    }));
  }
  replaceVoteId(oldId, newId) { // keeps stored votes in step with a player replacement
    this._enqueue(null, async () => {
      for (const [prop, kind] of [['Voter', 'title'], ['Target', 'rich_text']])
        for (const pg of await this._queryAll(this.db.votes, { filter: { property: prop, [kind]: { equals: oldId } } }))
          await this.n.pages.update({ page_id: pg.id, properties: { [prop]: prop === 'Voter' ? title(newId) : text(newId) } });
    });
  }
  log(event, detail = '') {
    this._enqueue(null, () => this.n.pages.create({
      parent: { database_id: this.db.log }, properties: { Event: title(event), Detail: text(detail) },
    }));
  }

  // ---------- victory board ----------
  addScores(rows) { // rows: [id, name, victory, placement]
    for (const [id, name, vic, plc] of rows) {
      this._enqueue(null, async () => {
        const found = await this._queryAll(this.db.scores, { filter: { property: 'DiscordId', rich_text: { equals: id } } });
        if (found.length) {
          const p = found[0].properties;
          const v = (p.Victory.number ?? 0) + vic, pl = (p.Placement.number ?? 0) + plc, g = (p.Games.number ?? 0) + 1;
          await this.n.pages.update({ page_id: found[0].id, properties: {
            Player: title(name), Victory: { number: v }, Placement: { number: pl }, Total: { number: v + pl }, Games: { number: g } } });
        } else {
          await this.n.pages.create({ parent: { database_id: this.db.scores }, properties: {
            Player: title(name), DiscordId: text(id), Victory: { number: vic }, Placement: { number: plc },
            Total: { number: vic + plc }, Games: { number: 1 } } });
        }
      });
    }
    // Jobs run in order, so this one runs after every write above (the board must not repaint with stale data).
    this._enqueue(null, async () => { await this.onScoresSaved?.(); });
  }
  async exportScores() { // every row, with ids, for backups
    return (await this._queryAll(this.db.scores)).filter((r) => !r.archived).map((r) => {
      const p = r.properties;
      return { player: txt(p.Player), id: txt(p.DiscordId), victory: p.Victory.number ?? 0, placement: p.Placement.number ?? 0, total: p.Total.number ?? 0, games: p.Games?.number ?? 0 };
    });
  }
  async getScores(limit = 20) {
    const rows = await this._queryAll(this.db.scores, { sorts: [{ property: 'Total', direction: 'descending' }] });
    return rows.slice(0, limit).map((r) => {
      const p = r.properties;
      return { name: txt(p.Player), victory: p.Victory.number ?? 0, placement: p.Placement.number ?? 0, total: p.Total.number ?? 0, games: p.Games?.number ?? 0 };
    });
  }

  // ---------- reset (keeps the victory board) ----------
  async archiveGame() {
    for (const d of ['players', 'votes', 'events'])
      if (this.db[d]) for (const pg of await this._queryAll(this.db[d]))
        this._enqueue(null, () => this.n.pages.update({ page_id: pg.id, archived: true }));
    try { if (fs.existsSync(this.eventFile)) fs.renameSync(this.eventFile, path.join(this.eventDir, `events-${Date.now()}.jsonl`)); } catch (e) { console.warn('Could not rotate the event file:', e.message); }
  }

  // ---------- restore (disaster recovery; used by restore.js, never by the running bot) ----------
  /** Replaces the live game rows with a snapshot. Writes directly (not queued) and reports progress. */
  async restore(snap, { withScores = false, withEvents = true, log = console.log } = {}) {
    const wipe = async (d) => { if (!this.db[d]) return; for (const pg of await this._queryAll(this.db[d])) { if (!pg.archived) { await this.n.pages.update({ page_id: pg.id, archived: true }); await sleep(350); } } };
    await this.n.databases.retrieve({ database_id: this.db.players }).then((m) => { this.extraProps = ['TankName', 'Username', 'ArtMessageId'].every((k) => k in m.properties); });
    log('Clearing the live players, votes and events…');
    for (const d of ['players', 'votes', 'events']) await wipe(d);
    for (const [key, val, pageProp] of [['state', snap.state, 'statePage'], ['infra', snap.infra, 'infraPage']]) {
      const properties = { Key: title(key), Value: text(JSON.stringify(val ?? {})) };
      if (this[pageProp]) await this.n.pages.update({ page_id: this[pageProp], properties });
      else {
        const existing = (await this._queryAll(this.db.game)).find((pg) => txt(pg.properties.Key) === key);
        this[pageProp] = existing ? (await this.n.pages.update({ page_id: existing.id, properties })).id : (await this.n.pages.create({ parent: { database_id: this.db.game }, properties })).id;
      }
      await sleep(350);
    }
    log(`Writing ${snap.players.length} players…`);
    for (const p of snap.players) { await this.createPlayer({ ...p }); await sleep(350); }
    let nv = 0;
    for (const [rnd, byRound] of Object.entries(snap.votes ?? {})) for (const [voter, target] of Object.entries(byRound)) {
      await this.n.pages.create({ parent: { database_id: this.db.votes }, properties: { Voter: title(voter), Round: { number: Number(rnd) }, Target: text(target) } }); nv++; await sleep(350);
    }
    log(`Wrote ${nv} votes.`);
    if (withEvents && this.db.events) {
      log(`Writing ${snap.events.length} events (about ${Math.ceil(snap.events.length * 0.4 / 60)} min)…`);
      for (const ev of snap.events) {
        await this.n.pages.create({ parent: { database_id: this.db.events }, properties: { Seq: title(String(ev.seq).padStart(6, '0')), Type: text(ev.type), Day: { number: ev.day ?? 0 }, Data: text(JSON.stringify(ev)) } });
        await sleep(350);
      }
    }
    // The local file is rewritten from the snapshot so a restart sees the same log.
    try { fs.mkdirSync(this.eventDir, { recursive: true }); fs.writeFileSync(this.eventFile, snap.events.map((e) => JSON.stringify(e)).join('\n') + (snap.events.length ? '\n' : '')); } catch (e) { log(`Could not write the local event file: ${e.message}`); }
    if (withScores) {
      const have = new Set((await this.exportScores()).map((r) => r.id));
      for (const r of snap.scores ?? []) if (!have.has(r.id)) {
        await this.n.pages.create({ parent: { database_id: this.db.scores }, properties: { Player: title(r.player), DiscordId: text(r.id), Victory: { number: r.victory }, Placement: { number: r.placement }, Total: { number: r.total }, Games: { number: r.games } } }); await sleep(350);
      }
      log('Victory board rows restored (existing rows were left untouched).');
    }
  }
}
