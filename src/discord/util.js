// Small shared Discord helpers.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';

export const EPH = MessageFlags.Ephemeral;
export const NOPING = { parse: [] };
export const ROOMS = 15;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const pad = (n) => String(n).padStart(2, '0');
export const unix = (dt) => Math.floor(dt?.toSeconds?.() ?? dt / 1000);
/** In-flight guard: one press is one effect. begin(key) is false while an earlier press with the same key is still being processed. */
export const inflight = () => { const s = new Set(); return { begin: (k) => (s.has(k) ? false : (s.add(k), true)), end: (k) => s.delete(k), has: (k) => s.has(k) }; };
export const fail = (msg) => ({ ok: false, msg: `❌ ${msg}` });

export const btn = (id, label, emoji, style = ButtonStyle.Secondary, disabled = false) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setEmoji(emoji).setStyle(style).setDisabled(disabled);
export const row = (...c) => new ActionRowBuilder().addComponents(...c);
