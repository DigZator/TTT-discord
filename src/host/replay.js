// Read-only game replay built from the event log: step through a game day by day and event by event.
// It folds the recorded deltas and never touches the live game, the archive or the Victory Board.
import { EmbedBuilder, ButtonStyle, StringSelectMenuBuilder, AttachmentBuilder } from 'discord.js';
import { EPH, btn, row } from '../discord/util.js';
import { fold, findGaps, dayIndex } from '../replay/reducer.js';
import { hostText } from '../engine/describe.js';
import { renderBoard } from '../render/board.js';
import { tile, rangeOf } from '../engine/index.js';
import { colorForSlot } from '../engine/colors.js';

export class ReplayMethods {
  async startReplay(i, events, label) {
    if (!events?.length) return i.editReply({ content: '❌ There are no recorded events to replay yet.' });
    const sorted = [...events].sort((a, b) => a.seq - b.seq);
    const sess = { events: sorted, days: dayIndex(sorted), pos: 0, label, ...findGaps(sorted) };
    this.replays ??= new Map();
    this.replays.set(i.user.id, sess);
    return i.editReply(this.replayPayload(sess));
  }

  async handleReplay(i) {
    const sess = this.replays?.get(i.user.id);
    if (!sess) return i.reply({ content: 'This replay has expired. Start it again from the panel or with /replay.', flags: EPH });
    const last = sess.events.length - 1, dayOf = () => sess.days.findIndex((d) => sess.pos >= d.start && sess.pos <= d.end);
    switch (i.customId) {
      case 'hr:prev': sess.pos = Math.max(0, sess.pos - 1); break;
      case 'hr:next': sess.pos = Math.min(last, sess.pos + 1); break;
      case 'hr:dprev': { const k = dayOf(); sess.pos = sess.days[Math.max(0, sess.pos === sess.days[k].start ? k - 1 : k)].start; break; }
      case 'hr:dnext': sess.pos = sess.days[Math.min(sess.days.length - 1, dayOf() + 1)].start; break;
      case 'hr:day': sess.pos = sess.days[Number(i.values[0])]?.start ?? sess.pos; break;
      default: break;
    }
    return i.update(this.replayPayload(sess));
  }

  replayPayload(sess) {
    const { events, days, pos } = sess, ev = events[pos], s = fold(events, pos + 1);
    const nm = (id) => s.names.get(id) ?? `…${String(id).slice(-4)}`;
    const grid = s.state.grid ?? 16, all = [...s.players.values()], living = all.filter((p) => p.alive && p.x != null);
    const dead = all.filter((p) => !p.alive).sort((a, b) => (a.placement ?? 99) - (b.placement ?? 99));
    const di = days.findIndex((d) => pos >= d.start && pos <= d.end), d = days[di];
    const table = living.map((p) => `${tile(p.x, p.y).padEnd(3)} ${p.name.slice(0, 14).padEnd(14)} ❤${p.hearts} ⚡${p.ap} 🔭${rangeOf(p)}`).join('\n');
    const embed = new EmbedBuilder().setColor(0x5865f2)
      .setTitle(`🎞️ Replay · ${d.day === 0 ? 'Setup' : `Day ${d.day}`} · event ${pos - d.start + 1}/${d.count} of the day`)
      .setDescription(`**#${ev.seq}** · <t:${Math.floor(new Date(ev.ts).getTime() / 1000)}:f>\n${hostText(ev, nm)}`.slice(0, 4000))
      .addFields(
        { name: `Living tanks (${living.length})`, value: table ? `\`\`\`\n${table}\n\`\`\`` : '—' },
        { name: 'Eliminated', value: dead.map((p) => `#${p.placement ?? '?'} ${p.name}`).join(' · ').slice(0, 1000) || '—' },
        { name: 'Game', value: `${s.state.status} · round ${s.state.round} · grid ${grid}×${grid}${s.state.peaceActive ? ' · 🕊️ World Peace pending' : ''}${s.state.paused ? ' · paused' : ''}` },
      ).setFooter({ text: `Source: ${sess.label} · ${events.length} events · read-only` });
    if (sess.gaps.length || sess.unknown.length)
      embed.addFields({ name: '⚠️ Gaps in the record', value: [...sess.gaps.map((g) => `Missing events #${g[0]}–#${g[1]}${g[2] ? ` (${g[2]})` : ''}: what happened there is unknown.`), sess.unknown.length ? `${sess.unknown.length} event(s) with an unknown format.` : ''].filter(Boolean).join('\n').slice(0, 1000) });
    const start = Math.min(Math.max(0, di - 12), Math.max(0, days.length - 25));
    const options = days.slice(start, start + 25).map((x, k) => ({ label: x.day === 0 ? 'Setup (lobby and briefing)' : `Day ${x.day}`, description: `${x.count} events`, value: String(start + k), default: start + k === di }));
    return {
      content: '', embeds: [embed],
      files: [new AttachmentBuilder(renderBoard(living, { grid, art: this.s.art?.imgs?.(), theme: this.s.boardTheme, colors: new Map(living.filter((p) => p.slot).map((p) => [p.id, colorForSlot(p.slot)])) }), { name: 'replay.png' })],
      attachments: [],
      components: [
        row(new StringSelectMenuBuilder().setCustomId('hr:day').setPlaceholder('Jump to a day').addOptions(options)),
        row(btn('hr:dprev', 'Day', '⏮️'), btn('hr:prev', 'Event', '◀️', ButtonStyle.Primary), btn('hr:next', 'Event', '▶️', ButtonStyle.Primary), btn('hr:dnext', 'Day', '⏭️')),
      ],
    };
  }
}
