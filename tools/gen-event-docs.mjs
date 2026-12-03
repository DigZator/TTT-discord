// Generates schema/EVENTS.md (the human reference) from schema/event.v2.json. Run: node tools/gen-event-docs.mjs
import fs from 'node:fs';
import { SCHEMA } from '../src/engine/schema.js';

const row = (cells) => `| ${cells.join(' | ')} |`;
const fields = (o) => Object.entries(o ?? {}).map(([k, t]) => `\`${k}\`: ${t}`).join(', ') || '—';
const out = [
  `# Event schema, version ${SCHEMA.version}`, '',
  'Generated from `schema/event.v2.json`; edit that file, then run `node tools/gen-event-docs.mjs`.', '',
  '**Order.** Every command runs under the engine lock, so commands are processed one at a time. `seq` is gapless and is the only ordering key. `ts` is strictly increasing (each event takes max(now, previous + 1 ms)) and is for display and audit. There are no ties to break.', '',
  '**Commands.** Every event caused by one user command shares `cmd`. A move of N tiles records N `move.step` events (own `seq` and `ts`, `step` 1 to N) followed by one `action.move` summary. `recv_ts` is when the command arrived, before it waited for the lock.', '',
  '**Old logs.** Version 1 events (no `cmd`, `recv_ts`, `actor`, `input`, `outcome`, `step`) are still readable.', '',
  '## Envelope', '', row(['Field', 'Type', 'Required', 'Meaning']), row(['---', '---', '---', '---']),
  ...Object.entries({ ...Object.fromEntries(Object.entries(SCHEMA.envelope.required).map(([k, t]) => [k, [t, 'yes']])), ...Object.fromEntries(Object.entries(SCHEMA.envelope.optional).map(([k, t]) => [k, [t, 'no']])) })
    .map(([k, [t, r]]) => row([`\`${k}\``, t, r, SCHEMA.envelope.doc[k] ?? ''])), '',
  '## Event types', '', row(['Type', 'Meaning', 'Required fields', 'Optional fields']), row(['---', '---', '---', '---']),
  ...Object.entries(SCHEMA.types).map(([t, d]) => row([`\`${t}\``, d.doc, fields(d.required), fields(d.optional)])), '',
];
fs.writeFileSync(new URL('../schema/EVENTS.md', import.meta.url), out.join('\n'));
console.log(`schema/EVENTS.md written (${Object.keys(SCHEMA.types).length} types)`);
