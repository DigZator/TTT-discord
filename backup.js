// Takes a backup straight from Notion (use before migrations/maintenance, or when the bot is not running).
//   node backup.js [reason]      -> writes backups/ttt-backup-<time>-seq<N>.json and, if possible, posts it to the backups thread
// The running bot also backs up on its own (every BACKUP_INTERVAL_HOURS and at key moments) from its live memory.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Store } from './src/store/store.js';
import { fromStore, verifySnapshot } from './src/backup/snapshot.js';

const reason = process.argv[2] || 'manual (command line)';
const store = new Store();
const snap = await fromStore(store, { reason });
const v = verifySnapshot(snap);
console.log(`Players ${v.stats.players} · votes ${v.stats.votes} · events ${v.stats.events} (last #${v.stats.lastSeq}) · status ${v.stats.status}`);
for (const w of v.warnings) console.log('⚠️ ', w);
for (const e of v.errors) console.log('❌', e);

let buf = Buffer.from(JSON.stringify(snap)), ext = 'json';
if (buf.length > 7.5e6) { buf = zlib.gzipSync(buf); ext = 'json.gz'; }
const name = `ttt-backup-${new Date().toISOString().replace(/[:.]/g, '-')}-seq${snap.lastSeq}.${ext}`;
fs.mkdirSync('backups', { recursive: true });
fs.writeFileSync(path.join('backups', name), buf);
console.log(`✅ Saved backups/${name} (${Math.ceil(buf.length / 1024)} KB)${v.ok ? '' : ' - with the problems listed above'}`);

const thread = snap.infra?.backupThread;
if (thread && process.env.DISCORD_TOKEN) {
  const form = new FormData();
  form.append('payload_json', JSON.stringify({ content: `💾 **Backup** · ${reason} · day ${snap.day} · event #${snap.lastSeq} · ${snap.players.length} tanks`, allowed_mentions: { parse: [] } }));
  form.append('files[0]', new Blob([buf]), name);
  const r = await fetch(`https://discord.com/api/v10/channels/${thread}/messages`, { method: 'POST', headers: { Authorization: `Bot ${process.env.DISCORD_TOKEN}` }, body: form });
  console.log(r.ok ? '✅ Posted to the backups thread in #masterlogger.' : `⚠️  Could not post to Discord (HTTP ${r.status}); the local file is still saved.`);
} else console.log('ℹ️  No backups thread known yet; only the local file was written.');
process.exit(v.ok ? 0 : 1);
