// Discord adapter for the archive pipeline (src/archive/job.js). Written against discord.js v14; NOT exercised against a live server by the
// test suite (the pipeline itself is). Dry-run it on a test server before the first live archive.
import { ChannelType, PermissionFlagsBits as P, ThreadAutoArchiveDuration } from 'discord.js';
import { DateTime } from 'luxon';
import { parseMarker } from '../archive/transcript.js';

const LOCK = P.SendMessages | P.SendMessagesInThreads | P.CreatePublicThreads | P.CreatePrivateThreads | P.AddReactions;
const FIRST = '0';

/** CF-13 / AR-16: the number of the current game (the first game is 001), kept in the persisted infra record. */
export const gameNo = (inf) => inf?.gameNo ?? 1;
export const gameTag = (n) => `game-${String(n).padStart(3, '0')}`;

/** CF-13: the host-only channel `#game-NNN-archive` in the ARCHIVE category. Found by name if it already exists (a resumed job), else created. */
export async function ensureArchiveChannel(s, tag) {
  const results = await s.chan('results'); if (!results) throw new Error('#game-results does not exist; run /setup-server');
  const name = `${tag}-archive`, all = await s.guild.channels.fetch();
  const found = [...all.values()].find((c) => c && c.name === name && c.parentId === results.parentId);
  if (found) return found;
  return s.guild.channels.create({ name, type: ChannelType.GuildText, parent: results.parentId, topic: `Archive of ${tag}. Host only by default; opening it exposes every thread in it, including the Masterlogger transcript.`, permissionOverwrites: s.buildOW().hidden, reason: 'TTT archive' });
}

export const normalise = (m) => ({
  id: m.id, ts: m.createdAt.toISOString(), author: { id: m.author?.id, name: m.member?.displayName ?? m.author?.globalName ?? m.author?.username, bot: !!m.author?.bot },
  content: m.content ?? '', edited: !!m.editedTimestamp, reply: m.reference?.messageId ?? null,
  attachments: [...m.attachments.values()].map((a) => ({ name: a.name, url: a.url, size: a.size })),
  embeds: m.embeds.map((e) => ({ title: e.title, description: e.description, fields: e.fields?.map((f) => ({ name: f.name, value: f.value })) })),
});

export function makeArchiveIo(s, { tz = 'UTC', summary }) {
  const g = s.guild, inf = s.infra, lockedThreads = [];
  const fetchCh = (id) => (id ? g.channels.fetch(id).catch(() => null) : null);
  const names = new Map();
  for (const p of s.engine.players.values()) { names.set(p.id, p.name); }
  for (const [k, id] of Object.entries(inf.roles ?? {})) names.set(`r${id}`, k);
  for (const [k, id] of Object.entries(inf.channels ?? {})) names.set(`c${id}`, k);

  async function* pages(ch, { before } = {}) { // newest first, 100 at a time
    let cursor = before;
    for (;;) {
      const batch = await ch.messages.fetch({ limit: 100, ...(cursor ? { before: cursor } : {}) });
      if (!batch.size) return;
      yield [...batch.values()];
      cursor = batch.last().id;
      if (batch.size < 100) return;
    }
  }
  const sourceChannel = (src) => fetchCh(src.channelId);

  return {
    names,
    async lock(job) {
      job.lockState = {};
      const keys = new Set(['world', 'killfeed', 'announcements', 'jury', 'alliance', 'logger']);
      const ids = [...keys].map((k) => inf.channels[k]).concat(inf.rooms.filter((r) => r?.uid).map((r) => r.channel)).filter(Boolean);
      for (const id of ids) {
        const ch = await fetchCh(id); if (!ch) continue;
        job.lockState[id] = [...ch.permissionOverwrites.cache.values()].map((o) => ({ id: o.id, type: o.type, allow: o.allow.bitfield.toString(), deny: o.deny.bitfield.toString() }));
        const roleIds = [inf.roles.tank, inf.roles.jury, inf.roles.spectator].filter(Boolean);
        const targets = new Set([...ch.permissionOverwrites.cache.keys(), ...roleIds]);
        for (const t of targets) {
          if (t === inf.roles.host || t === g.client.user.id) continue;
          await ch.permissionOverwrites.edit(t, { SendMessages: false, SendMessagesInThreads: false, CreatePublicThreads: false, CreatePrivateThreads: false, AddReactions: false }, { reason: 'TTT archive: read-only' }).catch(() => {});
        }
      }
      const al = await fetchCh(inf.channels.alliance);
      if (al?.threads) for (const th of (await al.threads.fetchActive()).threads.values()) { if (!th.locked) { await th.setLocked(true, 'TTT archive').catch(() => {}); job.lockState[`t${th.id}`] = true; } }
    },
    async unlock(job) {
      for (const [id, v] of Object.entries(job.lockState ?? {})) {
        if (id.startsWith('t')) { const th = await fetchCh(id.slice(1)); await th?.setLocked(false).catch(() => {}); continue; }
        const ch = await fetchCh(id); if (!ch) continue;
        await ch.permissionOverwrites.set(v.map((o) => ({ id: o.id, type: o.type, allow: BigInt(o.allow), deny: BigInt(o.deny) }))).catch(() => {});
      }
    },

    async listSources() {
      const out = [], tag = (p) => `${p.name}${p.username ? ` (@${p.username})` : ''}`;
      for (const [key, label] of [['world', 'world-forum'], ['killfeed', 'killfeed'], ['announcements', 'announcements'], ['jury', 'jury'], ['logger', 'masterlogger']])
        if (inf.channels[key]) out.push({ key, label, kind: 'channel', channelId: inf.channels[key] });
      const logger = await fetchCh(inf.channels.logger);
      if (logger?.threads) for (const th of (await logger.threads.fetchActive()).threads.values())
        out.push({ key: `logger-${th.id}`, label: `masterlogger · ${th.name}`, kind: 'thread', channelId: th.id, skip: 'bot artifact thread (backups and replays): the summary carries the final snapshot, the replay and the full event log' });
      const al = await fetchCh(inf.channels.alliance);
      if (al?.threads) {
        const th = [...(await al.threads.fetchActive()).threads.values()];
        for (const type of ['private', 'public']) { try { th.push(...(await al.threads.fetchArchived({ type, fetchAll: true })).threads.values()); } catch { /* none */ } }
        const seen = new Set();
        for (const t of th) if (!seen.has(t.id)) { seen.add(t.id); out.push({ key: `alliance-${t.id}`, label: `alliance · ${t.name}`, kind: 'thread', channelId: t.id }); }
      }
      for (const r of inf.rooms) {
        if (!r?.uid) continue; const p = s.engine.players.get(r.uid), who = p ? tag(p) : r.uid;
        if (r.channel) out.push({ key: `room-${r.n}`, label: `room ${r.n} · ${who}`, kind: 'channel', channelId: r.channel, room: r.n });
        if (r.thread) out.push({ key: `dash-${r.n}`, label: `dashboard ${r.n} · ${who}`, kind: 'thread', channelId: r.thread, room: r.n });
      }
      return out;
    },
    async lastMessageId(src) { const ch = await sourceChannel(src); if (!ch) return null; const m = await ch.messages.fetch({ limit: 1 }); return m.first()?.id ?? null; },

    async ensureDest(job, src) {
      const results = (await fetchCh(job.archiveChannel)) ?? (await s.chan('results')); if (!results) throw new Error('the archive channel does not exist');
      const th = await results.threads.create({ name: `${job.game} · ${src.label}`.slice(0, 100), type: ChannelType.PublicThread, autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek, reason: 'TTT archive' });
      return th.id;
    },
    async fetchBatch(src, after, limit, boundary) {
      const ch = await sourceChannel(src); if (!ch) return [];
      const got = await ch.messages.fetch({ limit, after: after ?? FIRST });
      return [...got.values()].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1)).filter((m) => BigInt(m.id) <= BigInt(boundary)).map(normalise);
    },
    async post(destId, post) {
      const d = await fetchCh(destId); if (!d) throw new Error('destination thread is gone');
      const base = { content: post.content, allowedMentions: { parse: [] } };
      if (!post.files?.length) return d.send(base);
      try { return await d.send({ ...base, files: post.files.map((f) => ({ attachment: f.url, name: f.name })) }); }
      catch { return d.send({ ...base, content: `${post.content}\n-# ${post.files.length} attachment(s) could not be re-uploaded (link expired or too large): ${post.files.map((f) => f.name).join(', ')}`.slice(0, 2000) }); }
    },
    async postNote(destId, text) { const d = await fetchCh(destId); if (!d) throw new Error('destination thread is gone'); await d.send({ content: text.slice(0, 2000), allowedMentions: { parse: [] } }); },
    async destTail(destId) { const d = await fetchCh(destId); const m = d ? await d.messages.fetch({ limit: 1 }) : null; return m?.first()?.content ?? null; },
    async readMarkers(destId) { const d = await fetchCh(destId), out = []; if (!d) return out; for await (const pg of pages(d)) for (const m of pg) if (parseMarker(m.content)) out.push(m.content); return out; },
    async countSource(src, boundary, exclude) {
      const ch = await sourceChannel(src); let n = 0; if (!ch) return 0;
      for await (const pg of pages(ch)) for (const m of pg) if (BigInt(m.id) <= BigInt(boundary) && !exclude.has(m.id)) n++;
      return n;
    },

    async postSummary(job) { return summary(job); },

    async clearSource(src) {
      const ch = await sourceChannel(src);
      if (ch) await ch.delete('TTT archive: copied and verified').catch((e) => { if (e.status !== 404) throw e; });
      if (src.kind === 'channel') {
        for (const [k, id] of Object.entries(inf.channels)) if (id === src.channelId) inf.channels[k] = null;
        const r = inf.rooms.find((x) => x?.channel === src.channelId); if (r) { r.channel = null; r.thread = null; r.dash = null; r.profile = null; }
        if (inf.channels.logger == null) { inf.backupThread = null; inf.replayThread = null; }
      } else { const r = inf.rooms.find((x) => x?.thread === src.channelId); if (r) { r.thread = null; r.dash = null; } }
      s.saveInfra();
    },
    now: () => DateTime.now().setZone(tz),
  };
}
