// Interaction router for every host button, select menu and modal.
import { ButtonStyle, StringSelectMenuBuilder } from 'discord.js';
import { THEMES, THEME_LABELS } from '../render/board.js';
import { tile, rangeOf } from '../engine/index.js';
import { EPH, NOPING, pad, unix, btn, row } from '../discord/util.js';
import { modal, CONFIRM, ok } from './util.js';
import { hostText } from '../engine/describe.js';

export class HandlerMethods {
  // ---------- interaction router ----------
  async handle(i) {
    if (!this.s.isHost(i)) return i.reply({ content: '🔒 Host only.', flags: EPH });
    if (i.customId.startsWith('hr:')) return this.handleReplay(i);
    const id = i.customId, s = this.s, e = this.e, hid = i.user.id;
    const ui = this.ui.get(hid) ?? {}; this.ui.set(hid, ui);
    const slotRec = () => (ui.slot ? s.room(ui.slot) : null);
    const needPlayer = async () => {
      const r = slotRec();
      if (!r) { await ok(i, '❌ Choose a slot first.'); return null; }
      if (!r.uid) { await ok(i, '❌ That slot has no player.'); return null; }
      return r;
    };
    const log = (a, reason, b, c) => s.logHost(i, a, reason, b, c);

    try {
      if (id === 'h:theme') {
        const v = i.values[0]; if (!THEMES[v]) return await ok(i, '❌ Unknown theme.');
        s.infra.boardTheme = v; s.saveInfra(); s.boardForce = true; log('board theme', THEME_LABELS[v]);
        if (s.released) s.identityChanged(null); // the legend image follows the theme
        return await ok(i, `🎨 The public board now uses the **${THEME_LABELS[v]}** theme.`);
      }
      if (id === 'h:slot') { ui.slot = Number(i.values[0]); return await i.update(this.pmPayload(hid)); }
      if (id === 'h:archsel') { ui.arch = i.values[0]; return await i.update(await this.archAccessPayload(hid)); }
      if (id === 'h:user') { ui.user = i.values[0]; return await i.update(this.pmPayload(hid)); }

      // ----- modal submissions -----
      if (id.startsWith('hm:')) {
        const [, action, arg] = id.split(':');
        const reason = (i.fields.fields.has('reason') ? i.fields.getTextInputValue('reason').trim() : '') || '—';
        if (i.fields.fields.has('confirm') && i.fields.getTextInputValue('confirm').trim().toUpperCase() !== 'CONFIRM')
          return await ok(i, '❌ Not confirmed — nothing was changed.');
        const n = Number(arg), rec = Number.isInteger(n) && n > 0 ? s.room(n) : null;
        switch (action) {
          case 'end': { await i.deferReply({ flags: EPH }); const r = await e.endGame(); log('end game', reason); this.dirty = true; return await ok(i, r.msg); }
          case 'archive': {
            await i.deferReply({ flags: EPH }); const r = await this.startArchive(reason, i); if (r.ok) log('archive game', reason);
            return await ok(i, r.ok ? `🗃️ ${r.msg}` : `❌ ${r.msg}`);
          }
          case 'archopen': {
            await i.deferReply({ flags: EPH }); if (!ui.arch) return await ok(i, '❌ Choose an archive channel first.');
            const r = await this.setArchiveAccess(ui.arch, true); if (r.ok) log(`archive opened to everyone: #${r.name}`, reason, 'host only', 'read-only for Tank, Jury, Spectator');
            return await ok(i, r.ok ? r.msg : `❌ ${r.msg}`);
          }
          case 'archclear': { await i.deferReply({ flags: EPH }); const r = this.confirmArchive(); if (r.ok) log('archive: delete originals + reset', reason); return await ok(i, r.ok ? r.msg : `❌ ${r.msg}`); }
          case 'reset': {
            await i.deferReply({ flags: EPH });
            try { await this.emergencyReset(reason, i); } catch (err) { return await ok(i, `❌ Nothing was reset: the snapshot could not be saved (${err.message}).`); }
            log('reset game (no archive; snapshot saved)', reason); return await ok(i, '🔄 Game reset without archiving. The snapshot and event log are in the host-only #game-NNN-archive channel. Rooms are unassigned.');
          }
          case 'settings': {
            await i.deferReply({ flags: EPH });
            const f = (k) => i.fields.getTextInputValue(k).trim(), before = JSON.stringify(e.state.settings);
            const r = await e.setSettings({ minPlayers: f('min'), gridSize: f('grid'), expectedPlayers: f('expected') });
            if (r.ok) log('edit settings', reason, before, JSON.stringify(e.state.settings));
            this.dirty = true; return await ok(i, r.ok ? r.msg : `❌ ${r.msg}`);
          }
          case 'sched': {
            await i.deferReply({ flags: EPH });
            const f = (k) => i.fields.getTextInputValue(k).trim(), rem = f('remind').split(/[,\s/]+/).filter(Boolean);
            if (rem.length < 2 || rem.length > 3) return await ok(i, '❌ Reminders: give two or three numbers, e.g. `20, 10, 15` (minutes before the window opens, before it closes, and before voting closes; the third is optional, 0 turns the jury reminder off).');
            const patch = { windowStart: f('start'), windowEnd: f('end'), remindOpen: rem[0], remindClose: rem[1], ...(rem[2] != null ? { remindJury: rem[2] } : {}), tally: f('tally'), mapRelease: f('map') };
            const before = e.sch, r = await e.setSchedule(patch);
            // TM-17: a running game needs a second step. The change waits here until the Host presses the button and types CONFIRM.
            if (!r.ok && r.code === 'confirm-schedule') {
              ui.pendingSched = patch;
              return await i.editReply({ content: r.msg, components: [row(btn('h:schedgo', 'Apply to the running game', '🕒', ButtonStyle.Danger))] });
            }
            if (r.ok) log('edit schedule', reason, JSON.stringify(before), JSON.stringify(e.sch));
            this.dirty = true; return await ok(i, r.msg);
          }
          case 'schedgo': {
            await i.deferReply({ flags: EPH });
            const patch = ui.pendingSched; if (!patch) return await ok(i, '❌ Nothing is waiting for confirmation. Open the schedule form again.');
            ui.pendingSched = null;
            const before = e.sch, r = await e.setSchedule(patch, { confirmed: true }); // the rules are checked again: the clock may have moved
            if (r.ok) log('edit schedule (running game)', reason, JSON.stringify(before), JSON.stringify(e.sch));
            this.dirty = true; return await ok(i, r.msg);
          }
          case 'content': { await i.deferReply({ flags: EPH }); await s.syncContent(); log('re-post rules content', reason); return await ok(i, '📜 Rules, game rules, FAQ, alliance and jury text re-posted.'); }
          case 'trig': { await i.deferReply({ flags: EPH }); const r = await e.trigger(arg); log(`trigger ${arg}`, reason); return await ok(i, r.msg); }
          case 'elim': { const r = await e.adminEliminate(rec?.uid); log(`eliminate ${rec?.uid}`, reason); return await ok(i, r.msg); }
          case 'revive': { const r = await e.adminRevive(rec?.uid); log(`revive ${rec?.uid}`, reason); return await ok(i, r.msg); }
          case 'remove': { // mid-game: the tank is eliminated but the room stays; lobby: the slot is freed
            const old = rec?.uid, artMsg = e.players.get(old)?.artMsgId, r = await e.removePlayer(old);
            if (r.ok && e.isPre()) { await s.art.deleteMsg(artMsg); s.art.cache.delete(old); }
            if (r.ok && e.isPre()) await s.unassignRoom(n); // before the first window the slot is simply freed
            log(`remove ${old}`, reason); this.dirty = true; return await ok(i, r.msg);
          }
          case 'replace': {
            if (!ui.user) return await ok(i, '❌ Choose the new Discord user in the Player Management panel first.');
            if (s.roomOf(ui.user)) return await ok(i, '❌ That user already has a slot.');
            await i.deferReply({ flags: EPH });
            const member = await s.guild.members.fetch(ui.user).catch(() => null);
            if (!member) return await ok(i, '❌ That user is not in this server.');
            const old = rec.uid, r = await e.replacePlayer(old, ui.user, member.user.username);
            if (r.ok) { await s.unassignRoom(n, { keepThread: true }); await s.assignRoom(n, ui.user); s.identityChanged(ui.user); }
            log(`replace ${old} → ${ui.user}`, reason); this.dirty = true; return await ok(i, r.msg);
          }
          case 'tname': { // host override of a tank name (empty resets to the default)
            const r = await e.setTankName(rec?.uid, i.fields.getTextInputValue('name'), { host: true });
            if (r.ok) log(`set tank name ${rec?.uid}`, reason); return await ok(i, r.msg);
          }
          case 'modify': {
            const r = await e.adminSet(rec?.uid, i.fields.getTextInputValue('field'), i.fields.getTextInputValue('value'));
            if (r.ok) log(`modify ${r.name}.${r.field}`, reason, r.before, r.after);
            this.dirty = true; return await ok(i, r.ok ? `✏️ ${r.msg}` : r.msg);
          }
        }
        return;
      }

      // ----- buttons -----
      switch (id) {
        case 'h:init': {
          await i.deferReply({ flags: EPH }); log('initialise game', '—');
          return await ok(i, await s.setup(hid));
        }
        case 'h:start': {
          await i.deferReply({ flags: EPH });
          const r = await e.start(); this.dirty = true;
          if (!r.ok && r.code === 'confirm-start')
            return await i.editReply({ content: `${r.msg} Start anyway? Before ${e.mapText()} the game is scheduled and the map opens at ${e.mapText()}; at or after it, the map opens immediately.`,
              components: [row(btn('h:startconfirm', `Start with ${r.count} players`, '▶️', ButtonStyle.Danger))] });
          if (r.ok) log('start game', '—');
          return await ok(i, r.msg);
        }
        case 'h:startconfirm': {
          await i.deferReply({ flags: EPH });
          const r = await e.start({ confirmed: true }); if (r.ok) log('start game (fewer than max players, confirmed)', '—'); this.dirty = true;
          return await ok(i, r.msg);
        }
        case 'h:pause': { const r = await e.pause(); log('pause game', '—'); this.dirty = true; return await ok(i, r.msg); }
        case 'h:archacc': return await i.reply(await this.archAccessPayload(hid));
        case 'h:archopen': return ui.arch ? await i.showModal(modal('hm:archopen', 'Open the archive to everyone (read-only)', CONFIRM)) : await ok(i, '❌ Choose an archive channel first.');
        case 'h:archclose': {
          if (!ui.arch) return await ok(i, '❌ Choose an archive channel first.');
          await i.deferReply({ flags: EPH }); const r = await this.setArchiveAccess(ui.arch, false); if (r.ok) log(`archive made host only: #${r.name}`, '—', 'read-only for Tank, Jury, Spectator', 'host only');
          return await ok(i, r.ok ? r.msg : `❌ ${r.msg}`);
        }
        case 'h:arch:resume': { const r = this.resumeArchive(); return await ok(i, r.ok ? r.msg : `❌ ${r.msg}`); }
        case 'h:arch:cancel': { await i.deferReply({ flags: EPH }); const r = await this.cancelArchive(); this.dirty = true; return await ok(i, r.ok ? '🛑 Archive cancelled; the channels are writable again.' : `❌ ${r.msg}`); }
        case 'h:arch:clear': { // confirmation in the usual way: the existing reason + CONFIRM modal
          return await i.showModal(modal('hm:archclear', 'Delete originals + reset the server', CONFIRM));
        }
        case 'h:resume': { // the Host chooses what happens to the schedule
          const info = e.pauseInfo();
          if (!info) return await ok(i, '❌ The game is not paused.');
          return await i.reply({ flags: EPH, content: `**Resume the game** (paused for ${info.text}).\n` +
            '**Shift schedule** (default): the time the pause took from today\'s cycle is given back: the rest of today\'s events and the window move later. Tomorrow is back on the normal schedule.\n' +
            '**Skip missed events**: the original clock is kept. You will be asked which missed events to perform now (opening the window with the AP grant, the jury tally). Reminders are dropped; voting stop and window close run at once.',
            components: [row(btn('h:resume:shift', 'Shift schedule', '⏩', ButtonStyle.Success), btn('h:resume:skip', 'Skip missed events', '⏭️'))] });
        }
        case 'h:resume:shift': {
          await i.deferUpdate();
          const r = await e.resume({ mode: 'shift' });
          if (r.ok) log('resume game (shift)', '—'); this.dirty = true;
          return await i.editReply({ content: r.msg, components: [] });
        }
        case 'h:resume:skip': { // ask which of the missed events to perform
          const plan = e.resumePlan();
          if (!plan) return await ok(i, '❌ The game is not paused.');
          if (!plan.items.length) { // nothing to decide
            await i.deferUpdate(); const r = await e.resume({ mode: 'skip' });
            if (r.ok) log('resume game (skip)', '—'); this.dirty = true;
            return await i.editReply({ content: r.msg, components: [] });
          }
          const lines = plan.items.map((x, n) => `**${n + 1}. ${x.label}**\n${x.detail}`);
          const menu = new StringSelectMenuBuilder().setCustomId('h:resume:pick').setPlaceholder('Perform these now…').setMinValues(1).setMaxValues(plan.items.length)
            .addOptions(plan.items.map((x) => ({ label: x.label.slice(0, 100), value: x.id })));
          return await i.update({ content: `**Skip mode** (paused for ${plan.text}). These events fell inside the pause. Choose the ones to **perform now**; everything you do not choose is skipped.\n\n${lines.join('\n\n')}\n\n` +
            `Run at once either way: voting stops${plan.closing.length ? `; ${plan.closing.join('; ')}` : ''}. A window that is skipped never opens and brings no penalty.`.slice(0, 1900),
            components: [row(menu), row(btn('h:resume:none', 'Skip all of them', '⏭️', ButtonStyle.Danger))] });
        }
        case 'h:resume:pick': case 'h:resume:none': {
          await i.deferUpdate();
          const perform = id === 'h:resume:pick' ? i.values : [], r = await e.resume({ mode: 'skip', perform });
          if (r.ok) log(`resume game (skip; performed: ${perform.join(', ') || 'none'})`, '—'); this.dirty = true;
          return await i.editReply({ content: r.msg, components: [] });
        }
        case 'h:sched': { const c = e.sch; // the permanent schedule (a pause shift is for the current cycle only)
           return await i.showModal(modal('hm:sched', `Schedule (${e.tz})`, [
          { id: 'start', label: 'Operation window opens (24h HH:MM)', value: c.windowStart },
          { id: 'end', label: 'Operation window closes (24h HH:MM)', value: c.windowEnd },
          { id: 'remind', label: 'Reminders: before open, before close, jury', value: `${c.remindOpen}, ${c.remindClose}, ${c.remindJury}` },
          { id: 'tally', label: 'Jury tally: minutes before the window opens', value: String(c.tally) },
          { id: 'map', label: 'Map release time (24h HH:MM)', value: c.mapRelease }])); }
        case 'h:schedgo': return ui.pendingSched ? await i.showModal(modal('hm:schedgo', 'Apply the schedule change to the running game', CONFIRM)) : await ok(i, '❌ Nothing is waiting for confirmation. Open the schedule form again.');
        case 'h:settings': {
          if (e.state.status !== 'lobby') return await ok(i, `❌ Settings are locked once the game has started (grid ${e.gridSize()}×${e.gridSize()}, minimum ${e.minPlayers}).`);
          const st = e.state.settings ?? {}, g = e.gridInfo();
          return await i.showModal(modal('hm:settings', 'Game settings', [
            { id: 'min', label: 'Minimum players to start', value: String(e.minPlayers) },
            { id: 'grid', label: `Grid size ${8}-${16} (empty = automatic)`, value: st.gridSize ? String(st.gridSize) : '', required: false, ph: `recommended ${g.recommended}` },
            { id: 'expected', label: 'Expected number of players (optional)', value: st.expectedPlayers ? String(st.expectedPlayers) : '', required: false }]));
        }
        case 'h:killer': { // CF-10: toggled at any time; logged like every host action
          const was = e.showKiller, r = await e.setShowKiller(!was);
          log('show killer', '—', was ? 'on' : 'off', e.showKiller ? 'on' : 'off'); this.dirty = true;
          return await ok(i, r.msg);
        }
        case 'h:replay': { // read-only replay of the current game's event log
          await i.deferReply({ flags: EPH });
          return await this.startReplay(i, e.events, 'this game');
        }
        case 'h:replayjson': { // the replay JSON of the current game (verified; a failure raises a Host alert instead)
          await i.deferReply({ flags: EPH });
          const r = await this.exportReplayFile('host request'); log('export replay json', '—');
          return await ok(i, r.ok ? `🎞️ Replay posted to the replays thread in #masterlogger: \`${r.name}\` (${Math.ceil(r.size / 1024)} KB)${r.complete ? '' : '. The game is still running, so the file is marked in progress.'}` : `❌ ${r.error ?? 'The export failed (see #masterlogger).'}`);
        }
        case 'h:backup': {
          await i.deferReply({ flags: EPH });
          const r = await s.runBackup('host'); log('backup now', '—');
          return await ok(i, r ? `💾 Backup posted to the backups thread in #masterlogger: \`${r.name}\`` : '❌ The backup failed (see #masterlogger).');
        }
        case 'h:hist': {
          const r = await needPlayer(); if (!r) return;
          const p = e.players.get(r.uid), nm = (id) => e.players.get(id)?.name ?? id;
          const lines = e.eventsFor(r.uid).slice(-25).map((ev) => `\`#${ev.seq}\` <t:${Math.floor(new Date(ev.ts).getTime() / 1000)}:t> ${hostText(ev, nm)}`);
          return await i.reply({ flags: EPH, allowedMentions: NOPING, content: `**${p.name}: last ${lines.length} events (full detail, host only)**\n${lines.join('\n') || '—'}`.slice(0, 1990) });
        }
        case 'h:end': return await i.showModal(modal('hm:end', 'End game (no archive yet)', CONFIRM));
        case 'h:archive': return await i.showModal(modal('hm:archive', 'Archive game + reset server', CONFIRM));
        case 'h:reset': return await i.showModal(modal('hm:reset', 'Reset game WITHOUT archiving', CONFIRM));
        case 'h:pm': return await i.reply(this.pmPayload(hid));
        case 'h:gs': return await i.reply({ flags: EPH, content: '**Game State**', components: [row(btn('h:inspect', 'Inspect state', '🔍'), btn('h:boardrefresh', 'Refresh board', '🖼️'), btn('h:resync', 'Re-sync dashboards', '🎛️'), btn('h:content', 'Re-post rules', '📜'), btn('h:backup', 'Backup now', '💾')), row(s.themeSelect('h:theme', `Public board theme (now: ${THEME_LABELS[s.boardTheme]})`, s.boardTheme)), row(btn('h:replayjson', 'Replay JSON', '🎞️'))] });
        case 'h:so': {
          const nxt = e.nextEventTime(), pe = e.peaceEndReal();
          return await i.reply({ flags: EPH, content: `**Scheduled Operations**\nBot clock: ${this.clock()}\nNext event: ${nxt ? `<t:${unix(nxt)}:R>` : '—'}\nWorld Peace: ${pe ? `holds <t:${unix(pe)}:R>` : 'none pending'}`,
            components: [row(btn('h:trig:daily', 'AP Allocation', '⚡'), btn('h:trig:tally', 'Jury Tally', '⚖️'), btn('h:trig:penalty', 'Inactivity Check', '⏰'), btn('h:boardrefresh', 'Board Refresh', '🖼️')),
              row(btn('h:trig:map', 'Release Map Now', '🗺️'), btn('h:trig:activate', 'Open First Window Now', '🔔'))] });
        }
        case 'h:mon': return await i.reply({ flags: EPH, embeds: [this.monitorEmbed()] });
        case 'h:inspect': return await i.reply({ flags: EPH, content: `\`\`\`json\n${JSON.stringify(e.state, null, 1).slice(0, 1800)}\n\`\`\`` });
        case 'h:boardrefresh': s.boardForce = true; log('board refresh', '—'); return await ok(i, '🖼️ Board refresh queued.');
        case 'h:resync': s.touchAll(); log('resync dashboards', '—'); return await ok(i, '🎛️ Dashboards refreshing.');
        case 'h:content': return await i.showModal(modal('hm:content', 'Re-post rules (deletes and re-posts them)', CONFIRM));
        case 'h:list': {
          const lines = s.infra.rooms.map((r, k) => {
            const p = r?.uid ? e.players.get(r.uid) : null;
            if (!p) return `player-${pad(k + 1)} — empty`;
            return p.alive ? `player-${pad(k + 1)} — ${p.name}${p.username && p.username !== p.name ? ` (@${p.username})` : ''} ${p.x == null ? '' : tile(p.x, p.y)} ❤${p.hearts} ⚡${p.ap} 🔭${rangeOf(p)}${p.active ? ' ✅' : ''}` : `player-${pad(k + 1)} — ${p.name} 💀 #${p.placement}${flag}`;
          });
          return await i.reply({ flags: EPH, content: `\`\`\`\n${lines.join('\n')}\n\`\`\`` });
        }
        case 'h:assign': {
          if (!ui.slot || !ui.user) return await ok(i, '❌ Choose a slot and a user first.');
          const r = slotRec();
          if (r.uid === ui.user) { // returning player (rejoined the server): re-grant room, dashboard and jury access
            await i.deferReply({ flags: EPH }); await s.assignRoom(ui.slot, ui.user); log(`re-grant access ${ui.user} → player-${pad(ui.slot)}`, '—');
            return await ok(i, `🔑 Access to player-${pad(ui.slot)} was re-granted to <@${ui.user}>.`);
          }
          if (r.uid) return await ok(i, '❌ That slot belongs to someone else. Use Replace to move the tank to a different account.');
          if (s.roomOf(ui.user)) return await ok(i, '❌ That user already has a slot.');
          await i.deferReply({ flags: EPH });
          const member = await s.guild.members.fetch(ui.user).catch(() => null);
          if (!member) return await ok(i, '❌ That user is not in this server.');
          const res = await e.join(ui.user, member.user.username, ui.slot);
          if (!res.ok) return await ok(i, `${res.msg}\n(Once a game is running, new accounts take over existing tanks via Replace.)`);
          await s.assignRoom(ui.slot, ui.user); log(`assign ${ui.user} → player-${pad(ui.slot)}`, '—'); this.dirty = true;
          return await ok(i, `✅ **${member.user.username}** assigned to player-${pad(ui.slot)}.`);
        }
        case 'h:replace': return (await needPlayer()) && await i.showModal(modal(`hm:replace:${ui.slot}`, 'Replace player', CONFIRM));
        case 'h:remove': return (await needPlayer()) && await i.showModal(modal(`hm:remove:${ui.slot}`, 'Remove player', CONFIRM));
        case 'h:elim': return (await needPlayer()) && await i.showModal(modal(`hm:elim:${ui.slot}`, 'Eliminate tank', CONFIRM));
        case 'h:revive': return (await needPlayer()) && await i.showModal(modal(`hm:revive:${ui.slot}`, 'Revive tank', CONFIRM));
        case 'h:tname': return (await needPlayer()) && await i.showModal(modal(`hm:tname:${ui.slot}`, 'Set tank name', [
          { id: 'name', label: 'New tank name (empty resets to the username)', required: false }, { id: 'reason', label: 'Reason (logged)', long: true }]));
        case 'h:artrm': { const r = await needPlayer(); if (!r) return; await i.deferReply({ flags: EPH });
          const done = await s.art.remove(r.uid); log(`remove art ${r.uid}`, '—'); return await ok(i, done ? '🗑️ Display art removed.' : 'That tank has no display art.'); }
        case 'h:modify': return (await needPlayer()) && await i.showModal(modal(`hm:modify:${ui.slot}`, 'Modify tank values', [
          { id: 'field', label: 'Field: hearts (0 = eliminate) / ap / invested / position', ph: 'ap' }, { id: 'value', label: 'New value', ph: '5  (or C7 for position)' }, { id: 'reason', label: 'Reason (logged)', long: true }]));
        case 'h:details': {
          const r = await needPlayer(); if (!r) return;
          const p = e.players.get(r.uid), voted = e.votes[e.state.round]?.[p.id];
          return await i.reply({ flags: EPH, allowedMentions: NOPING, content: `**${p.name}** (<@${p.id}>${p.username ? ` · @${p.username}` : ''}) — player-${pad(ui.slot)}\n` + (p.alive
            ? `📍 ${p.x == null ? '—' : tile(p.x, p.y)} · ❤️ ${p.hearts} · ⚡ ${p.ap} · 🔭 range ${rangeOf(p)} (invested ${p.invested}) · active: ${p.active ? 'yes' : 'no'}`
            : `💀 placement #${p.placement} · jury vote this round: ${voted ? `for ${e.players.get(voted)?.name}` : 'not cast'}`) });
        }
        default:
          if (id.startsWith('h:trig:')) return await i.showModal(modal(`hm:trig:${id.split(':')[2]}`, `Trigger ${id.split(':')[2]}`, CONFIRM));
      }
    } catch (err) {
      s.error(err, `host ${id}`);
      const msg = '⚠️ Something went wrong; it was logged to #masterlogger.';
      if (i.deferred || i.replied) i.editReply({ content: msg, components: [] }).catch(() => {}); else i.reply({ content: msg, flags: EPH }).catch(() => {});
    }
  }
}
