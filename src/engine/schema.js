// Event schema validation. Reads schema/event.v2.json (the single source of truth for event types and fields).
// No dependencies: the schema uses a small type-token vocabulary (see the $comment in the schema file).
import fs from 'node:fs';

export const SCHEMA = JSON.parse(fs.readFileSync(new URL('../../schema/event.v2.json', import.meta.url), 'utf8'));
export const EVENT_VERSION = SCHEMA.version;
export const READABLE_VERSIONS = SCHEMA.readableVersions;
export const EVENT_TYPES = Object.keys(SCHEMA.types);

const isInt = (v) => Number.isInteger(v);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Does value `v` satisfy the type token `tok` (e.g. "string|null", "enum:ok,fail")? */
function okType(v, tok) {
  if (tok.startsWith('enum:')) return tok.slice(5).split(',').includes(v);
  return tok.split('|').some((t) => {
    switch (t) {
      case 'any': return true;
      case 'null': return v === null;
      case 'string': return typeof v === 'string';
      case 'int': return isInt(v);
      case 'number': return typeof v === 'number' && Number.isFinite(v);
      case 'boolean': return typeof v === 'boolean';
      case 'object': return isObj(v);
      case 'array': return Array.isArray(v);
      default: return false;
    }
  });
}

function checkFields(ev, req, opt, errs, where) {
  for (const [f, tok] of Object.entries(req)) {
    if (ev[f] === undefined) errs.push(`${where}: missing "${f}"`);
    else if (!okType(ev[f], tok)) errs.push(`${where}: "${f}" must be ${tok}`);
  }
  for (const [f, tok] of Object.entries(opt)) if (ev[f] !== undefined && !okType(ev[f], tok)) errs.push(`${where}: "${f}" must be ${tok}`);
}

/** Returns a list of problems with a v2 event (empty = valid). */
export function validateEvent(ev) {
  const errs = [];
  if (!isObj(ev)) return ['event is not an object'];
  const env = SCHEMA.envelope;
  checkFields(ev, env.required, env.optional, errs, 'envelope');
  if (ev.v !== EVENT_VERSION) errs.push(`envelope: "v" must be ${EVENT_VERSION}`);
  if (isInt(ev.seq) && ev.seq < 1) errs.push('envelope: "seq" must be 1 or more');
  for (const c of ev.changes ?? []) {
    if (!isObj(c) || typeof c.uid !== 'string' || !(isObj(c.set) || c.removed === true)) { errs.push('changes: each entry needs uid and set, or removed:true'); break; }
  }
  const def = SCHEMA.types[ev.type];
  if (!def) { errs.push(`unknown event type "${ev.type}"`); return errs; }
  const req = def.required ?? {}, opt = def.optional ?? {};
  checkFields(ev, req, opt, errs, ev.type);
  const known = new Set([...Object.keys(env.required), ...Object.keys(env.optional), ...Object.keys(req), ...Object.keys(opt)]);
  for (const f of Object.keys(ev)) if (ev[f] !== undefined && !known.has(f)) errs.push(`${ev.type}: unexpected field "${f}"`);
  return errs;
}

/**
 * Reader for logs written by any readable schema version. v1 events carry the same data without the v2 envelope fields
 * (cmd, recv_ts, actor, input, outcome, step), so they are returned unchanged. Throws on an unreadable version.
 */
export function readEvent(ev) {
  if (!READABLE_VERSIONS.includes(ev?.v)) throw new Error(`Unreadable event schema version ${ev?.v} (seq ${ev?.seq})`);
  return ev;
}
export const readEvents = (events) => events.map(readEvent);
