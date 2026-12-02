// Shared helpers for the host panel.
import { ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { EPH, row } from '../discord/util.js';

export const modal = (id, title, fields) => new ModalBuilder().setCustomId(id).setTitle(title).addComponents(
  ...fields.map((f) => row(new TextInputBuilder().setCustomId(f.id).setLabel(f.label)
    .setStyle(f.long ? TextInputStyle.Paragraph : TextInputStyle.Short).setRequired(f.required !== false).setPlaceholder(f.ph ?? '')
    .setValue(f.value ?? ''))));
export const CONFIRM = [{ id: 'reason', label: 'Reason (logged)', long: true }, { id: 'confirm', label: 'Type CONFIRM to proceed', ph: 'CONFIRM' }];
export const ok = (i, text) => (i.deferred || i.replied ? i.editReply({ content: text, components: [] }) : i.reply({ content: text, flags: EPH }));
