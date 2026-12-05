// Tank-name safety (ID-08): look-alike folding, mixed-script detection and reserved words. Pure, no Discord.

// Cyrillic and Greek letters that look like Latin ones (applied after lower-casing).
const LOOK = {
  а: 'a', в: 'b', с: 'c', ԁ: 'd', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', т: 't', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', ɡ: 'g',
  α: 'a', β: 'b', ε: 'e', η: 'n', ι: 'i', κ: 'k', μ: 'u', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', ω: 'w',
};

/** What a name looks like at a glance: case, spacing and punctuation are ignored; look-alike letters and digits are folded together. */
export function skeleton(raw) {
  let s = String(raw ?? '').normalize('NFKC').toLowerCase();
  s = [...s].map((c) => LOOK[c] ?? c).join('');
  s = s.replace(/[\s._'-]+/g, '').replace(/rn/g, 'm').replace(/vv/g, 'w');
  return s.replace(/[01i35]/g, (c) => ({ 0: 'o', 1: 'l', i: 'l', 3: 'e', 5: 's' })[c]);
}

/** True when one name mixes Latin letters with Cyrillic or Greek ones (the classic look-alike trick). */
export function mixedScript(raw) {
  const s = String(raw ?? '');
  return /\p{Script=Latin}/u.test(s) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(s);
}

const RESERVED = ['host', 'admin', 'administrator', 'moderator', 'mod', 'staff', 'bot', 'system', 'ttt', 'gamemaster', 'gm', 'everyone', 'here',
  'masterlogger', 'jury', 'spectator', 'announcement', 'announcements', 'server', 'owner', 'official', 'killfeed'].map(skeleton);
const RESERVED_RE = new RegExp(`^(the|official)?(${[...new Set(RESERVED)].join('|')})(official|bot)?[0-9]*$`);

/** Names that could pass for the Host, the bot or a system channel/role. */
export const isReserved = (raw) => RESERVED_RE.test(skeleton(raw));
