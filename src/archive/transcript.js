// Archive transcripts (pure, no Discord): turns normalised messages into posts for a #game-results thread.
//
// A normalised message: { id, ts (ISO), author: { id, name, bot }, content, attachments: [{ name, url, size }], embeds: [{ title, description, fields: [{ name, value }] }], edited?, reply? }
// One BATCH (up to 100 source messages) becomes a few posts followed by one marker post, "-# batch end · N messages · last ID".
// The marker is what makes copying resumable without duplicates (after a crash the destination's last post tells whether the batch landed)
// and what lets verification count what is really in the destination.
import { DateTime } from 'luxon';

export const POST_MAX = 1900;                 // Discord allows 2000; keep a margin
export const ATTACH_MAX = 8 * 1024 * 1024;    // per file re-uploaded; bigger files are listed by name
export const POST_FILES_MAX = 10, POST_BYTES_MAX = 8 * 1024 * 1024;
const MARK = /^-# batch end · (\d+) messages? · last (\d+)$/;

export const marker = (n, last) => `-# batch end · ${n} message${n === 1 ? '' : 's'} · last ${last}`;
export const parseMarker = (text) => { const m = MARK.exec(String(text ?? '').trim()); return m ? { n: Number(m[1]), last: m[2] } : null; };
const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Replaces <@id> / <@!id> / <#id> / <@&id> by readable names (never a live mention). */
export function plain(text, names = new Map()) {
  return String(text ?? '')
    .replace(/<@!?(\d+)>/g, (_, id) => `@${names.get(id) ?? id}`)
    .replace(/<@&(\d+)>/g, (_, id) => `@${names.get(`r${id}`) ?? 'role'}`)
    .replace(/<#(\d+)>/g, (_, id) => `#${names.get(`c${id}`) ?? id}`)
    .replace(/@(everyone|here)/g, '@\u200b$1');
}

/** One message as text lines + the files to re-upload and the ones only listed. */
export function renderMessage(m, { names = new Map(), tz = 'UTC', attachMax = ATTACH_MAX } = {}) {
  const when = DateTime.fromISO(m.ts).setZone(tz).toFormat('yyyy-LL-dd HH:mm:ss'), who = m.author?.name ?? m.author?.id ?? 'unknown';
  const lines = [`**${plain(who, names)}**${m.author?.bot ? ' 🤖' : ''} · ${when}${m.edited ? ' · edited' : ''}${m.reply ? ` · reply to ${m.reply}` : ''}`];
  const body = plain(m.content, names).trim(); if (body) lines.push(...body.split('\n').map((l) => `> ${l}`));
  for (const e of m.embeds ?? []) {
    const bits = [e.title, e.description, ...(e.fields ?? []).map((f) => `${f.name}: ${f.value}`)].filter(Boolean).join(' | ');
    if (bits) lines.push(`▫ ${plain(bits, names).replace(/\n+/g, ' ⏎ ').slice(0, 900)}`);
  }
  const uploads = [], listed = [];
  for (const a of m.attachments ?? []) {
    if (a.size != null && a.size > attachMax) { listed.push(a); lines.push(`📎 ${a.name} (${kb(a.size)}) — not re-uploaded (too large)`); }
    else { uploads.push(a); lines.push(`📎 ${a.name}${a.size != null ? ` (${kb(a.size)})` : ''}`); }
  }
  return { lines, uploads, listed };
}

/** Splits text that is longer than one post, at line ends where possible. */
function splitLong(text, max) {
  if (text.length <= max) return [text];
  const out = []; let cur = '';
  for (const line of text.split('\n')) {
    if (line.length > max) { if (cur) { out.push(cur); cur = ''; } for (let i = 0; i < line.length; i += max) out.push(line.slice(i, i + max)); continue; }
    if (cur.length + line.length + 1 > max) { out.push(cur); cur = line; } else cur = cur ? `${cur}\n${line}` : line;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * A batch of messages (oldest first) -> the posts to send: [{ content, files: [{ name, url }] }], ending with the marker post.
 * Also returns what was listed instead of re-uploaded, and how many messages were rendered.
 */
export function renderBatch(messages, opts = {}) {
  const max = opts.postMax ?? POST_MAX, posts = [], listed = [];
  let cur = '', files = [], bytes = 0, uploaded = 0;
  const flush = () => { if (cur || files.length) posts.push({ content: cur || '​', files }); cur = ''; files = []; bytes = 0; };
  for (const m of messages) {
    const r = renderMessage(m, opts); listed.push(...r.listed.map((a) => ({ ...a, message: m.id })));
    for (const piece of splitLong(r.lines.join('\n'), max)) {
      if (cur && cur.length + piece.length + 2 > max) flush();
      cur = cur ? `${cur}\n\n${piece}` : piece;
    }
    for (const a of r.uploads) { // files go with the post their message ended in; a post holds at most 10 files / 8 MB
      if (files.length >= POST_FILES_MAX || (files.length && bytes + (a.size ?? 0) > (opts.postBytesMax ?? POST_BYTES_MAX))) { flush(); cur = '​'; }
      files.push({ name: a.name, url: a.url, size: a.size }); bytes += a.size ?? 0; uploaded += 1;
    }
  }
  flush();
  const last = messages.at(-1)?.id;
  if (last) posts.push({ content: marker(messages.length, last), files: [] });
  return { posts, listed, uploaded, count: messages.length, last };
}

/** Messages that must not be archived: the bot's own temporary display-art copies. */
export const isExcluded = (m, exclude = new Set()) => exclude.has(m.id);

/** Sum of the messages the destination really holds, read from its marker posts (verification of the copy). */
export function countFromMarkers(postTexts) {
  let n = 0, last = null;
  for (const t of postTexts) { const p = parseMarker(t); if (p) { n += p.n; last = p.last; } }
  return { n, last };
}
