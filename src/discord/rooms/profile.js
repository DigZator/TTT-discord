// The pinned profile card in each room: tank name and display art.
import { EmbedBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, LabelBuilder, FileUploadBuilder } from 'discord.js';
import { EPH, NOPING, unix, btn, row } from '../util.js';

export class ProfileMethods {
  // ---------- profile card (the welcome message in each room) ----------
  queueProfile(n) { this.profileQ.add(n); }

  async profileWorker() {
    const n = this.profileQ.values().next().value; if (!n) return;
    this.profileQ.delete(n); await this.refreshProfile(n);
  }

  profilePayload(rec) {
    const e = this.engine, p = rec.uid ? e.players.get(rec.uid) : null; if (!p) return null;
    const when = this.released ? 'Your dashboard thread is right below this message.' : e.state.status === 'lobby' ? 'Your dashboard thread will appear in this room when the map opens.' : `Your dashboard thread will appear in this room when the map opens ${e.nextEventTime() ? `<t:${unix(e.nextEventTime())}:R>` : 'soon'}.`;
    const url = this.art.url(p.id);
    const embed = new EmbedBuilder().setColor(0x5865f2).setTitle(`🪖 Welcome, ${p.name}`)
      .setDescription(`This is your **private room**. Only you and the host can see it. Use it for notes and planning; the game itself is played from your dashboard.\n${when}`)
      .addFields(
        { name: 'Public tank name', value: p.tankName ? p.name : `${p.name} *(default: your username; choose a name below)*`, inline: true },
        { name: 'Display art', value: p.artMsgId ? '✅ Set (shown on the board)' : '— none (a coloured circle is used)', inline: true },
        { name: 'About names', value: 'Your tank name is how everyone sees you on the board and in announcements. You can change it and your art at any time. Your Discord account stays private.' });
    if (url) embed.setThumbnail(url);
    return { embeds: [embed], components: [row(btn('p:name', 'Set tank name', '✏️', ButtonStyle.Primary), btn('p:art', 'Set display art', '🖼️'), btn('p:artrm', 'Remove art', '🗑️', ButtonStyle.Secondary))], allowedMentions: NOPING };
  }

  async refreshProfile(n) {
    const rec = this.room(n); if (!rec?.uid) return;
    const payload = this.profilePayload(rec); if (!payload) return;
    const ch = await this.guild.channels.fetch(rec.channel).catch(() => null); if (!ch) return;
    const msg = rec.profile ? await ch.messages.fetch(rec.profile).catch(() => null) : null;
    if (msg) await msg.edit(payload);
    else { rec.profile = (await ch.send(payload)).id; this.saveInfra(); await (await ch.messages.fetch(rec.profile)).pin().catch(() => {}); }
  }

  /** Engine hook: a tank name changed. */
  onRenamed(uid) { const r = this.roomOf(uid); if (!r) return; this.queueRename(r.n); this.queueProfile(r.n); this.touch(uid); this.boardForce = true; }

  /** Art hook. */
  onArtChanged(uid) { const r = this.roomOf(uid); if (r) { this.queueProfile(r.n); this.touch(uid); } this.boardForce = true; }

  // ---------- profile buttons / modals (p: and pm: ids) ----------
  async profileInteraction(i) {
    const e = this.engine, uid = i.user.id, p = e.players.get(uid), id = i.customId;
    if (!p || !this.roomOf(uid)) return i.reply({ content: 'You are not in this game.', flags: EPH });
    if (id === 'p:name') return i.showModal(new ModalBuilder().setCustomId('pm:name').setTitle('Tank name').addComponents(
      row(new TextInputBuilder().setCustomId('name').setLabel('Tank name (3–16 characters; empty resets)').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(16).setValue(p.tankName ?? ''))));
    if (id === 'pm:name') { await i.deferReply({ flags: EPH }); const r = await e.setTankName(uid, i.fields.getTextInputValue('name')); return i.editReply(r.msg); }
    if (id === 'p:art') return i.showModal(new ModalBuilder().setCustomId('pm:art').setTitle('Display art').addLabelComponents(
      new LabelBuilder().setLabel('Image (PNG, JPEG or WebP, max 5 MB)').setDescription('Cropped to a square and shown on the board instead of a coloured circle.')
        .setFileUploadComponent(new FileUploadBuilder().setCustomId('file').setRequired(true).setMinValues(1).setMaxValues(1))));
    if (id === 'pm:art') {
      await i.deferReply({ flags: EPH });
      const att = i.fields.getUploadedFiles('file')?.first();
      if (!att) return i.editReply('❌ No image was uploaded.');
      try { await this.art.setFromAttachment(uid, att); return i.editReply('✅ Display art updated.'); }
      catch (err) { return i.editReply(`❌ ${err.message}`); }
    }
    if (id === 'p:artrm') { await i.deferReply({ flags: EPH }); return i.editReply((await this.art.remove(uid)) ? '🗑️ Display art removed.' : 'You have no display art.'); }
  }
}
