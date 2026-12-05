// Dashboard threads: the live per-player dashboard message and its buttons.
import { EmbedBuilder, ButtonStyle, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, AttachmentBuilder } from 'discord.js';
import { rangeOf, tile, THRESH } from '../../engine/index.js';
import { renderBoard, renderRange } from '../../render/board.js';
import { EPH, pad, unix, fail, btn, row, inflight } from '../util.js';

const pressing = inflight(); // UI-06: per player; a second click while the first is still being processed is dropped
import { embedColor } from '../../engine/colors.js';

const numModal = (id, title, label) => new ModalBuilder().setCustomId(id).setTitle(title).addComponents(
  row(new TextInputBuilder().setCustomId('n').setLabel(label).setStyle(TextInputStyle.Short).setRequired(true).setPlaceholder('e.g. 2')));

export class DashboardMethods {
  // ---------- dashboards ----------
  touch(uid, repost = false) {
    const r = this.roomOf(uid); if (!r) return;
    this.dirty.set(r.n, (this.dirty.get(r.n) ?? false) || repost);
    this.host && (this.host.dirty = true);
  }

  touchAll() { for (const r of this.infra?.rooms ?? []) if (r?.uid) this.touch(r.uid); }

  async dashWorker() {
    const next = this.dirty.entries().next().value; if (!next) return;
    this.dirty.delete(next[0]);
    await this.refreshDashboard(next[0], { repost: next[1] });
  }

  dashPayload(n) {
    const rec = this.room(n), e = this.engine, st = e.state, p = rec.uid ? e.players.get(rec.uid) : null;
    const embed = new EmbedBuilder().setTimestamp();
    if (!p) return { content: '', embeds: [embed.setTitle(`🎛️ Player ${pad(n)} — Dashboard`).setColor(0x747f8d).setDescription(rec.uid ? 'Waiting for game data…' : 'No player is assigned to this slot. Use /join to take a free slot.')], components: [] };

    const ui = this.ui.get(p.id) ?? { target: null }; this.ui.set(p.id, ui);
    const live = st.status === 'active', brief = st.status === 'briefing', win = live && !st.paused && e.inWindow();
    const rel = e.nextEventTime() ? `<t:${unix(e.nextEventTime())}:R>` : 'soon';
    embed.setTitle(`🎛️ ${p.name} — Dashboard`).setColor(this.colorOf(p.id) ? embedColor(this.colorOf(p.id)) : p.alive ? 0x57f287 : 0x747f8d);
    if (this.art.url(p.id)) embed.setThumbnail(this.art.url(p.id));
    const f = [];
    if (st.status === 'lobby') embed.setDescription('Waiting for the game to start. You can already set your tank name, art and map theme with the buttons below; the action buttons appear once the game is active.');
    else if (st.status === 'scheduled') embed.setDescription(`🗓️ The game is scheduled. The map opens ${rel}; your starting position is assigned then. The action buttons appear once the game is active.`);
    else if (brief) embed.setDescription(`📋 **Briefing** — the map is open. Study the board and use the alliance forum. Action buttons appear when the first operation window opens ${rel}. No AP is granted for it.`);
    else if (st.status === 'ended') embed.setDescription('🏁 This game has ended.');
    if (p.alive && st.status !== 'lobby') {
      const nx = THRESH.find((t) => t > p.invested);
      f.push(
        { name: '❤️ Hearts', value: `${'❤️'.repeat(p.hearts)}${'🖤'.repeat(Math.max(0, 4 - p.hearts))} (${p.hearts}/4)`, inline: true },
        { name: '⚡ AP', value: String(p.ap), inline: true },
        { name: '🔭 Range', value: String(rangeOf(p)), inline: true },
        { name: '📈 Range invested', value: `${p.invested} AP${nx ? ` (next upgrade at ${nx})` : ' (max)'}`, inline: true });
      if (p.x != null) f.push({ name: '📍 Position', value: tile(p.x, p.y), inline: true });
      if (live) f.push({ name: 'Active this window', value: p.active ? `✅ Yes — safe from the ${e.endStamp()} penalty` : `❌ No — take an action or Pass before ${e.endStamp()}`, inline: true });
    } else if (!p.alive) {
      const voted = e.votes[st.round]?.[p.id];
      f.push({ name: '💀 Eliminated', value: `Placement #${p.placement ?? '?'} · you now have access to #jury`, inline: true },
        { name: '⚖️ Jury vote', value: st.paused ? '⏸️ Paused' : !st.voteOpen ? `🔒 Closed until ${e.startStamp()}` : voted ? `✅ Cast (for ${e.players.get(voted)?.name ?? '?'})` : '❌ Not cast yet', inline: true });
    }
    const nxt = e.nextEventTime();
    if (st.paused && !live) f.push({ name: '⏸️ Paused', value: 'The host has paused the game.' });
    if (live) f.push({ name: '🕒 Operation window', value: (st.paused ? '⏸️ Paused' : win ? `🟢 Open until ${e.endStamp()}` : '🔴 Closed') + (nxt && !st.paused ? ` · next event <t:${unix(nxt)}:R>` : '') });
    if (st.peaceActive) f.push({ name: '☮️ World Peace pending', value: `Holds <t:${unix(e.peaceEndReal())}:R> unless someone attacks.` });
    if (f.length) embed.addFields(f);

    // CF-11 / UI-13: customisation buttons are live from join; action buttons appear once the game is Active and then stay
    // (enabled even outside the window: every click is checked against the window and rejected with a message).
    const rows = [];
    const custom = row(btn('p:name', 'Name', '✏️', ButtonStyle.Primary), btn('p:art', 'Art', '🖼️'), btn('p:artrm', 'Remove art', '🗑️'), btn('p:themebtn', 'Theme', '🎨'));
    if (live && p.alive) {
      const targets = e.targetsInRange(p.id);
      if (ui.target && !targets.some((t) => t.id === ui.target)) ui.target = null;
      rows.push(row(new StringSelectMenuBuilder().setCustomId('d:target').setDisabled(!targets.length)
        .setPlaceholder(targets.length ? '🎯 Choose a target (tanks in your range)' : 'No tanks in your range')
        .addOptions(targets.length ? targets.map((t) => ({ label: t.label.slice(0, 100), value: t.id, default: ui.target === t.id })) : [{ label: 'No tanks in range', value: 'none' }])));
      rows.push(row(btn('d:move:left', 'Left', '⬅️', ButtonStyle.Primary), btn('d:move:up', 'Up', '⬆️', ButtonStyle.Primary),
        btn('d:move:down', 'Down', '⬇️', ButtonStyle.Primary), btn('d:move:right', 'Right', '➡️', ButtonStyle.Primary)));
      rows.push(row(btn('d:atk', 'Attack', '🎯', ButtonStyle.Danger), btn('d:xfer', 'Transfer', '📦', ButtonStyle.Secondary),
        btn('d:heal', 'Heal', '❤️', ButtonStyle.Success), btn('d:upg', 'Invest in Range', '🔭', ButtonStyle.Secondary),
        btn('d:pass', 'Pass', '✅', ButtonStyle.Secondary)));
      rows.push(row(btn('d:map', 'Render Map', '🗺️'), btn('d:rng', 'Render Range', '📡'), btn('d:ref', 'Refresh', '🔄')));
    } else if (live && !p.alive) {
      const voted = e.votes[st.round]?.[p.id], canVote = st.voteOpen && !st.paused && !voted, living = e.living();
      rows.push(row(new StringSelectMenuBuilder().setCustomId('d:vote').setDisabled(!canVote || !living.length)
        .setPlaceholder(canVote ? '⚖️ Cast your jury vote' : 'Jury vote unavailable').addOptions(
          canVote && living.length ? living.map((t) => ({ label: `${t.name} — ${tile(t.x, t.y)}`.slice(0, 100), value: t.id })) : [{ label: 'n/a', value: 'none' }])));
      rows.push(row(btn('d:map', 'Render Map', '🗺️'), btn('d:ref', 'Refresh', '🔄')));
    } else if (brief) rows.push(row(btn('d:map', 'Render Map', '🗺️'), btn('d:rng', 'Render Range', '📡'), btn('d:ref', 'Refresh', '🔄')));
    else rows.push(row(btn('d:ref', 'Refresh', '🔄')));
    rows.push(custom);
    return { content: '', embeds: [embed], components: rows };
  }

  async refreshDashboard(n, { repost = false } = {}) {
    const rec = this.room(n); if (!rec?.thread) return;
    const th = await this.client.channels.fetch(rec.thread).catch(() => null); if (!th) return;
    if (th.archived) await th.setArchived(false).catch(() => {});
    const payload = this.dashPayload(n);
    if (rec.dash && !repost) {
      const last = (await th.messages.fetch({ limit: 1 }).catch(() => null))?.first();
      if (last?.id === rec.dash) { await last.edit(payload).catch(() => {}); return; }
    }
    if (rec.dash) await th.messages.delete(rec.dash).catch(() => {});
    const m = await th.send(payload); rec.dash = m.id; this.saveInfra();
  }

  /** Buttons, selects and modals on dashboards (custom ids d:* and m:*). */
  async dash(i) {
    const rec = this.roomOfThread(i.channelId), e = this.engine;
    if (!rec?.uid || i.user.id !== rec.uid) return i.reply({ content: 'This is not your dashboard.', flags: EPH });
    const uid = rec.uid, ui = this.ui.get(uid) ?? { target: null }; this.ui.set(uid, ui);
    const id = i.customId;

    if (id === 'd:target') { ui.target = i.values[0] === 'none' ? null : i.values[0]; return i.update(this.dashPayload(rec.n)); }
    if (id === 'd:xfer') return i.showModal(numModal('m:xfer', 'Transfer AP', 'AP to send'));
    if (id === 'd:upg') return i.showModal(numModal('m:upg', 'Invest in range', 'AP to invest'));
    if (id === 'd:map' || id === 'd:rng') {
      await i.deferReply({ flags: EPH });
      const me = e.players.get(uid); this.view(i, id === 'd:map' ? 'render-map' : 'render-range');
      if (id === 'd:map') return i.editReply({ content: `🗺️ Battlefield — your range is shaded ${(this.colorOf(uid)?.name ?? 'your colour').toLowerCase()}; tanks with a dashed ring are inside it.`, files: [new AttachmentBuilder(renderBoard(e.living(), { me: me?.alive ? me : null, art: this.art.imgs(), grid: e.gridSize(), colors: this.colorMap(), theme: this.themeFor(uid) }), { name: 'map.png' })] });
      if (!me?.alive || !e.isLive()) return i.editReply('You have no active tank.');
      const t = e.targetsInRange(uid);
      return i.editReply({ content: `📡 **Range ${rangeOf(me)}** — ${t.length ? t.map((x) => x.label).join('\n') : 'no other tanks in range.'}`, files: [new AttachmentBuilder(renderRange(e.living(), me, this.art.imgs(), e.gridSize(), this.colorMap(), this.themeFor(uid)), { name: 'range.png' })] });
    }

    await i.deferUpdate();
    if (!pressing.begin(uid)) return; // double-click: the first press is still running, so this one has no effect
    try {
    let res = null;
    if (id.startsWith('d:move:')) { const dir = id.split(':')[2]; res = await this.perform(i, `move ${dir}`, () => e.move(uid, dir, 1)); }
    else if (id === 'd:atk') res = ui.target ? await this.perform(i, 'attack', () => e.attack(uid, ui.target)) : fail('Choose a target first.');
    else if (id === 'd:heal') res = await this.perform(i, 'heal', () => e.heal(uid));
    else if (id === 'd:pass') res = await this.perform(i, 'pass', () => e.pass(uid));
    else if (id === 'd:vote') { const t = i.values[0]; res = t === 'none' ? fail('No vote available.') : await this.perform(i, 'vote', () => e.vote(uid, t)); }
    else if (id === 'm:xfer' || id === 'm:upg') {
      const n = parseInt(i.fields.getTextInputValue('n'), 10);
      if (!Number.isInteger(n) || n < 1) res = fail('Enter a whole number of at least 1.');
      else if (id === 'm:upg') res = await this.perform(i, `invest-range ${n}`, () => e.upgrade(uid, n));
      else res = ui.target ? await this.perform(i, `transfer ${n}`, () => e.transfer(uid, ui.target, n)) : fail('Choose a target first.');
    }
    await i.editReply(this.dashPayload(rec.n)).catch(() => {});
    if (res) await i.followUp({ content: res.msg, flags: EPH });
    } finally { pressing.end(uid); }
  }
}
