// Small shared Discord helpers.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';

export const EPH = MessageFlags.Ephemeral;
export const NOPING = { parse: [] };
export const ROOMS = 15;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const pad = (n) => String(n).padStart(2, '0');
export const unix = (dt) => Math.floor(dt?.toSeconds?.() ?? dt / 1000);
export const fail = (msg) => ({ ok: false, msg: `❌ ${msg}` });

export const btn = (id, label, emoji, style = ButtonStyle.Secondary, disabled = false) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setEmoji(emoji).setStyle(style).setDisabled(disabled);
export const row = (...c) => new ActionRowBuilder().addComponents(...c);
