import './strict.mjs';
// Patch 5: the Host can open a per-game archive channel later, and close it again (AR-13).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits as P } from 'discord.js';
import { ArchiveMethods } from '../src/host/archive.js';
import { PanelMethods } from '../src/host/panel.js';

const SPEC = 'role-spec';
function fake() {
  const set = [], recorded = [];
  const mk = (id, name, parentId = 'cat', specView = false) => ({ id, name, parentId,
    permissionOverwrites: { cache: new Map(specView ? [[SPEC, { allow: { has: (f) => f === P.ViewChannel } }]] : []), set: async (ow, why) => { set.push({ id, ow, why }); } } });
  const chans = new Map([['r', mk('r', 'game-results')], ['a1', mk('a1', 'game-001-archive', 'cat', true)], ['a2', mk('a2', 'game-002-archive')],
    ['a10', mk('a10', 'game-010-archive')], ['x', mk('x', 'game-003-archive', 'other')], ['m', mk('m', 'masterlogger')], ['n', mk('n', 'game-notes')]]);
  const s = { infra: { channels: { results: 'r' }, roles: { spectator: SPEC } }, buildOW: () => ({ hidden: ['HIDDEN'], readOnly: ['READONLY'] }),
    chan: async (k) => chans.get(s.infra.channels[k]), guild: { channels: { fetch: async (id) => (id ? chans.get(id) ?? null : chans) } } };
  const h = Object.create(ArchiveMethods.prototype); h.s = s; h.e = { record: (t, d) => recorded.push([t, d]) };
  return { h, set, recorded };
}

test('only per-game archive channels in the ARCHIVE category are listed, in numeric order, with their access', async () => {
  const { h } = fake(), l = await h.archiveChannels();
  assert.deepEqual(l.map((c) => [c.name, c.open]), [['game-001-archive', true], ['game-002-archive', false], ['game-010-archive', false]]);
});

test('opening sets the read-only overwrites and is logged as an archive step', async () => {
  const { h, set, recorded } = fake(), r = await h.setArchiveAccess('a2', true);
  assert.equal(r.ok, true); assert.deepEqual(set[0].ow, ['READONLY']); assert.equal(set[0].id, 'a2');
  assert.match(r.msg, /Masterlogger/); assert.deepEqual(recorded[0], ['archive.step', { step: 'access-open', source: 'game-002-archive', ok: true }]);
});

test('closing restores host-only; repeating either change is refused without touching Discord', async () => {
  const { h, set } = fake(), r = await h.setArchiveAccess('a1', false);
  assert.equal(r.ok, true); assert.deepEqual(set[0].ow, ['HIDDEN']);
  const again = await h.setArchiveAccess('a2', false); assert.equal(again.ok, false); assert.match(again.msg, /already host only/);
  const open = await h.setArchiveAccess('a1', true); assert.equal(open.ok, false); assert.match(open.msg, /already open/); assert.equal(set.length, 1);
});

test('channels that are not game archives cannot be changed through this action', async () => {
  const { h, set } = fake();
  for (const id of ['r', 'm', 'n', 'x', 'nope']) { const r = await h.setArchiveAccess(id, true); assert.equal(r.ok, false, id); }
  assert.equal(set.length, 0);
});

test('a Discord failure is reported and nothing is logged as done', async () => {
  const { h, recorded } = fake(), chans = await h.s.guild.channels.fetch();
  chans.get('a2').permissionOverwrites.set = async () => { throw new Error('Missing Permissions'); };
  const r = await h.setArchiveAccess('a2', true); assert.equal(r.ok, false); assert.match(r.msg, /Missing Permissions/); assert.equal(recorded.length, 0);
});

test('the panel always carries the Archive Access button; job buttons are added only while a job exists', () => {
  const p = Object.create(PanelMethods.prototype), ids = () => p.archiveButtons()[0].components.map((b) => b.data.custom_id);
  p._job = null; assert.deepEqual(ids(), ['h:archacc']);
  p._job = { status: 'waiting', phase: 'await-clear', sources: [] }; assert.deepEqual(ids(), ['h:archacc', 'h:arch:clear', 'h:arch:cancel']);
  p._job = { status: 'done', phase: 'done', sources: [] }; assert.deepEqual(ids(), ['h:archacc']);
});

test('the access panel lists channels, shows the selection and offers both actions', async () => {
  const { h } = fake(), p = Object.create(PanelMethods.prototype); p.s = h.s; p.ui = new Map([['u', { arch: 'a2' }]]); p.archiveChannels = h.archiveChannels.bind(h);
  const pl = await p.archAccessPayload('u');
  assert.match(pl.content, /<#a2>/); assert.match(pl.content, /Selected: <#a2>/);
  const [sel, btns] = pl.components.map((r) => r.components);
  assert.equal(sel[0].data.custom_id, 'h:archsel'); assert.equal(sel[0].options.find((o) => o.data.default).data.value, 'a2');
  assert.deepEqual(btns.map((b) => b.data.custom_id), ['h:archopen', 'h:archclose']);
});
