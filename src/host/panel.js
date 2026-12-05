// Host control panel payloads: the persistent panel, Player Management and Monitoring.
import { EmbedBuilder, ButtonStyle, StringSelectMenuBuilder, UserSelectMenuBuilder } from 'discord.js';
import { EPH, NOPING, ROOMS, pad, unix, btn, row } from '../discord/util.js';

export class PanelMethods {
  // ---------- persistent panel ----------
  payload() {
    const e = this.e, st = e.state, s = this.s;
    const assigned = s.infra.rooms.filter((r) => r?.uid).length;
    const base = { lobby: '🟡 Lobby', scheduled: '🗓️ Scheduled (map not yet released)', briefing: '📋 Briefing (map open, window not yet open)', active: '🟢 Active', ended: '🏁 Ended (awaiting archive)' }[st.status] ?? st.status;
    const status = st.paused ? `⏸️ Paused — ${base}` : base;
    const nxt = e.nextEventTime(), pe = e.peaceEndReal();
    const embed = new EmbedBuilder().setTitle('🛠️ Game Control Panel').setColor(0x5865f2).addFields(
      { name: 'Status', value: status, inline: true },
      { name: 'Game day', value: String(e.day()), inline: true },
      { name: 'Registered players', value: `${assigned}/${ROOMS}`, inline: true },
      { name: 'Living tanks', value: String(e.living().length), inline: true },
      ...this.setupFields(),
      { name: st.status === 'scheduled' ? 'Map release' : st.status === 'briefing' ? 'First window' : 'Next event', value: nxt && !st.paused ? `<t:${unix(nxt)}:R>` : '—', inline: true },
      { name: 'World Peace', value: pe ? `holds <t:${unix(pe)}:R>` : st.peaceUsed ? 'used' : 'not declared', inline: true },
      { name: 'Bot clock', value: this.clock(), inline: false },
      ...(this.archiveLine() ? [{ name: '🗃️ Archive', value: this.archiveLine(), inline: false }] : []),
    ).setTimestamp();
    return { content: '', embeds: [embed], components: [
      row(btn('h:init', 'Initialise / Repair', '🧱'), btn('h:start', 'Start Game', '▶️', ButtonStyle.Success), btn('h:pause', 'Pause Game', '⏸️'),
        btn('h:resume', 'Resume Game', '⏯️'), btn('h:end', 'End Game', '🏁', ButtonStyle.Danger)),
      row(btn('h:archive', 'Archive Game', '🗃️', ButtonStyle.Danger), btn('h:reset', 'Reset Game', '🔄', ButtonStyle.Danger), btn('h:pm', 'Player Management', '👥', ButtonStyle.Primary),
        btn('h:gs', 'Game State', '🎮', ButtonStyle.Primary), btn('h:so', 'Scheduled Ops', '⏱️', ButtonStyle.Primary)),
      row(btn('h:mon', 'Monitoring', '📊', ButtonStyle.Primary), btn('h:sched', 'Schedule', '🕒', ButtonStyle.Primary), btn('h:settings', 'Settings', '⚙️', ButtonStyle.Primary), btn('h:replay', 'Replay', '🎞️', ButtonStyle.Primary),
        btn('h:killer', `Show Killer: ${e.showKiller ? 'ON' : 'OFF'}`, '🎯', e.showKiller ? ButtonStyle.Success : ButtonStyle.Secondary)),
      ...this.archiveButtons(),
    ] };
  }

  /** Extra row while an archive job exists. */
  archiveButtons() {
    const j = this._job, b = [btn('h:archacc', 'Archive Access', '🔓', ButtonStyle.Primary)];
    if (j && !['cancelled', 'done'].includes(j.status)) {
      if (['failed', 'running'].includes(j.status)) b.push(btn('h:arch:resume', 'Resume archive', '▶️', ButtonStyle.Success));
      if (j.phase === 'await-clear' && j.status === 'waiting') b.push(btn('h:arch:clear', 'Delete originals + reset', '🗑️', ButtonStyle.Danger));
      if (!['clear', 'reset'].includes(j.phase) && !j.sources.some((x) => x.cleared)) b.push(btn('h:arch:cancel', 'Cancel archive', '🛑'));
    }
    return [row(...b)];
  }

  /** AR-13: choose a game archive channel, then open it (read-only for everyone) or make it host only. */
  async archAccessPayload(hid) {
    const u = this.ui.get(hid) ?? {}, list = await this.archiveChannels(), sel = list.find((c) => c.id === u.arch);
    if (!list.length) return { flags: EPH, content: '**Archive Access**\nNo game archive channel exists yet. One is created when an archive starts.', components: [] };
    return { flags: EPH, allowedMentions: NOPING,
      content: `**Archive Access**\nArchive channels are host only by default. Opening one lets every Tank, Jury and Spectator read it (read-only), **including the Masterlogger transcript and the jury votes**.\n` +
        `${list.map((c) => `${c.open ? '🔓 open' : '🔒 host only'} · <#${c.id}>`).join('\n')}\nSelected: ${sel ? `<#${sel.id}>` : '*none*'}`.slice(0, 1900),
      components: [row(new StringSelectMenuBuilder().setCustomId('h:archsel').setPlaceholder('Choose an archive channel')
        .addOptions(list.slice(-25).map((c) => ({ label: `#${c.name}`.slice(0, 100), description: c.open ? 'open to everyone (read-only)' : 'host only', value: c.id, default: c.id === u.arch })))),
      row(btn('h:archopen', 'Open (read-only)', '🔓', ButtonStyle.Danger), btn('h:archclose', 'Make host only', '🔒'))] };
  }

  /** Before the game starts: who has joined, who could, the grid and the minimum. After: the fixed grid. */
  setupFields() {
    const e = this.e, st = e.state, g = e.gridInfo(), s = e.state.settings ?? {};
    const grid = `${g.size}×${g.size}${g.auto ? ' (auto)' : ' (set by host)'}`;
    if (st.status !== 'lobby') return [{ name: 'Grid', value: `${g.size}×${g.size}`, inline: true }];
    return [
      { name: 'Players joined', value: `${e.players.size} / ${e.maxPlayers} max · minimum ${e.minPlayers}${s.expectedPlayers ? ` · expected ${s.expectedPlayers}` : ''}`, inline: true },
      { name: 'Server members (no host, no bots)', value: String(this.s.humanMemberCount()), inline: true },
      { name: 'Grid size', value: `${grid}\nRecommended for ${g.basis} player${g.basis === 1 ? '' : 's'}${s.expectedPlayers ? ' (expected)' : ' (joined)'}: ${g.recommended}×${g.recommended}`, inline: true },
    ];
  }

  // ---------- sub-panels ----------
  pmPayload(hid) {
    const u = this.ui.get(hid) ?? {}, s = this.s;
    const slots = s.infra.rooms.map((r, k) => ({ label: `player-${pad(k + 1)} — ${r?.uid ? (this.e.players.get(r.uid)?.name ?? 'assigned') : 'empty'}`, value: String(k + 1), default: u.slot === k + 1 }));
    const rec = u.slot ? s.room(u.slot) : null;
    return {
      content: `**Player Management**\nSlot: ${u.slot ? `player-${pad(u.slot)}${rec?.uid ? ` (<@${rec.uid}>)` : ' (empty)'}` : '*none*'} · User: ${u.user ? `<@${u.user}>` : '*none*'}\n` +
        '*Assign: add a player to an empty slot, or re-grant room access to a returning player. Replace: move a tank to a different account.*',
      allowedMentions: NOPING, flags: EPH,
      components: [
        row(new StringSelectMenuBuilder().setCustomId('h:slot').setPlaceholder('Choose a player slot').addOptions(slots)),
        row(new UserSelectMenuBuilder().setCustomId('h:user').setPlaceholder('Choose a Discord user (for Assign / Replace)')),
        row(btn('h:assign', 'Assign', '➕', ButtonStyle.Success), btn('h:replace', 'Replace', '🔁'), btn('h:remove', 'Remove', '➖', ButtonStyle.Danger),
          btn('h:details', 'Details', '🔎')),
        row(btn('h:elim', 'Eliminate', '💀', ButtonStyle.Danger), btn('h:revive', 'Revive', '✨'), btn('h:modify', 'Modify values', '✏️'), btn('h:list', 'View players', '📋'), btn('h:tname', 'Tank name', '🏷️')),
        row(btn('h:artrm', 'Remove art', '🗑️'), btn('h:hist', 'History', '📜')),
      ],
    };
  }

  monitorEmbed() {
    const e = this.e, st = e.state, s = this.s, ping = s.client.ws.ping;
    const players = [...e.players.values()], dead = players.filter((p) => !p.alive);
    const cast = Object.keys(e.votes[st.round] ?? {}).length;
    const nxt = e.nextEventTime(), pe = e.peaceEndReal();
    return new EmbedBuilder().setTitle('📊 Monitoring').setColor(0x5865f2).addFields(
      { name: 'Players', value: `${e.living().length} living · ${dead.length} eliminated · ${s.infra.rooms.filter((r) => r?.uid).length}/${ROOMS} slots`, inline: false },
      { name: 'Operation', value: `${st.status}${st.paused ? ' (paused)' : ''} · day ${e.day()} · window ${e.inWindow() ? 'OPEN' : 'closed'}`, inline: false },
      { name: 'Pending events', value: (nxt ? `next <t:${unix(nxt)}:R>\n${this.clock()}` : this.clock()) + (e.shiftMs() ? `\n⏩ Today's cycle is shifted ${Math.round(e.shiftMs() / 60000)} min by a pause; it ends with today's window and tomorrow is on the normal schedule.` : ''), inline: false },
      { name: 'World Peace', value: pe ? `holds <t:${unix(pe)}:R> (declared by ${e.players.get(st.peaceBy)?.name ?? '?'})` : st.peaceUsed ? 'already used' : 'not declared', inline: false },
      { name: 'Jury voting', value: `${st.voteOpen ? 'open' : 'closed'} · ${cast}/${dead.length} votes cast this round`, inline: false },
      { name: 'Recent actions', value: s.actions.slice(-8).join('\n') || '—', inline: false },
      { name: 'Bot health', value: `gateway ${ping >= 0 ? ping + ' ms' : 'n/a'} · uptime ${Math.round(process.uptime() / 60)} min · Notion queue ${s.store.jobs.length}${s.store.lastError ? `\nlast Notion error: ${s.store.lastError.slice(0, 200)}` : ''}`, inline: false },
    );
  }
}
