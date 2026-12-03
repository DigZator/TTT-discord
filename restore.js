// Verifies a backup and (only with --apply) restores it into the Notion databases.
//   node restore.js <backup.json[.gz]>                         dry run: checks counts, relations and the event log
//   node restore.js <file> --events notion|<events.jsonl>      also apply events newer than the backup (from the Notion Events DB / local file / a jsonl file)
//   node restore.js <file> --apply --yes [--with-scores] [--no-events] [--force]
// Stop the bot before --apply. Afterwards start the bot: it loads the restored data and the scheduler continues from the
// recovery point (the last applied event); scheduled effects already in the log are never applied twice.
import 'dotenv/config';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { Store } from './src/store/store.js';
import { applyTail, verifySnapshot } from './src/backup/snapshot.js';

const args = process.argv.slice(2), file = args.find((a) => !a.startsWith('--') && a !== args[args.indexOf('--events') + 1]);
const flag = (f) => args.includes(f), opt = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : null);
if (!file) { console.error('Usage: node restore.js <backup.json[.gz]> [--events notion|file.jsonl] [--apply --yes] [--with-scores] [--no-events] [--force]'); process.exit(2); }

const raw = fs.readFileSync(file);
let snap = JSON.parse((file.endsWith('.gz') ? zlib.gunzipSync(raw) : raw).toString('utf8'));
console.log(`Backup: ${snap.createdAt} · ${snap.reason} · last event #${snap.lastSeq}`);

const store = new Store();
const evSrc = opt('--events');
if (evSrc) {
  const tail = evSrc === 'notion' ? await store.loadEvents() : fs.readFileSync(evSrc, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const r = applyTail(snap, tail);
  snap = r.snap; console.log(`Applied ${r.applied} event(s) newer than the backup → recovery point #${snap.lastSeq}.`);
}

const v = verifySnapshot(snap);
console.log(`\nCounts: ${v.stats.players} players (${v.stats.alive} alive) · ${v.stats.votes} votes · ${v.stats.events} events · ${v.stats.scores} victory-board rows`);
console.log(`Game: ${v.stats.status}, round ${v.stats.round}, grid ${v.stats.grid}×${v.stats.grid}`);
for (const w of v.warnings) console.log('⚠️ ', w);
for (const e of v.errors) console.log('❌', e);
console.log(v.ok ? '\n✅ Verification passed.' : '\n❌ Verification found problems.');

if (!flag('--apply')) { console.log('Dry run only. Add --apply --yes to restore.'); process.exit(v.ok ? 0 : 1); }
if (!flag('--yes')) { console.error('Refusing to write without --yes.'); process.exit(2); }
if (!v.ok && !flag('--force')) { console.error('Not restoring a backup that fails verification (use --force to override).'); process.exit(1); }

await store.restore(snap, { withScores: flag('--with-scores'), withEvents: !flag('--no-events') });
console.log('\n✅ Restore written. Checklist before resuming play:');
console.log('  1. Start the bot and open /Monitoring: players, day and next event should match the numbers above.');
console.log('  2. Check the board and a couple of dashboards.');
console.log('  3. The game resumes from event #' + snap.lastSeq + '; effects already logged are not repeated. Use Resume if you had paused.');
process.exit(0);
