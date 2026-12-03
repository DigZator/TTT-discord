// Renders the public battlefield (square grid, side from the game: 8 to 16) (living tank positions only) as a PNG.
// renderBoard(players, { me, colors, art, grid })  - optional: shades the viewer's range (in their own colour) and rings tanks inside it.
// renderRange(players, me, art, grid, colors)      - same grid, range emphasised with distances on tanks in range.
// colors: Map uid -> { name, hex } (the slot colours). Without it, tanks fall back to the colour table in sorted order.
import { createCanvas } from '@napi-rs/canvas';
import { GRID, COLS, rangeOf } from '../engine/index.js';
import { TANK_COLORS, lum, rgba, textOn } from '../engine/colors.js';

const CELL = 44, M = 30;
const dist = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

// Background candidates. None of them is a tank colour.
export const THEMES = {
  charcoal: { bg: '#1e2124', a: '#25292d', b: '#2b2f33', line: '#3a3f44', label: '#9aa0a6', dark: true },
  navy: { bg: '#0c1622', a: '#12202f', b: '#172839', line: '#27405a', label: '#8fa6bd', dark: true },
  parchment: { bg: '#d9cfb4', a: '#e6dcc2', b: '#ddd2b6', line: '#b9ad8f', label: '#5b5340', dark: false },
};
export const THEME_LABELS = { charcoal: 'Charcoal', navy: 'Navy', parchment: 'Parchment' };
export const DEFAULT_THEME = THEMES[process.env.BOARD_THEME] ? process.env.BOARD_THEME : 'navy';
export const themeName = (t) => (THEMES[t] ? t : DEFAULT_THEME);

const ringOn = (ctx, cx, cy, rad, style, w, dash = []) => { ctx.save(); ctx.strokeStyle = style; ctx.lineWidth = w; ctx.setLineDash(dash); ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke(); ctx.restore(); };

/** One tank token: colour disc (or art inside a colour ring) with a thin dark + light outline, so Black and White stay visible. */
export function drawToken(ctx, cx, cy, R, c, img = null) {
  if (img) { ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, R - 2, 0, Math.PI * 2); ctx.clip(); ctx.drawImage(img, cx - R, cy - R, R * 2, R * 2); ctx.restore(); }
  else { ctx.fillStyle = c.hex; ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill(); }
  ringOn(ctx, cx, cy, R - 0.5, c.hex, 4);
  ringOn(ctx, cx, cy, R + 1, 'rgba(0,0,0,0.9)', 1.5); ringOn(ctx, cx, cy, R + 2.6, 'rgba(255,255,255,0.9)', 1.5);
}

const dims = (grid) => (typeof grid === 'number' ? { cols: grid, rows: grid } : grid);

function draw(players, { me = null, detail = false, art = null, grid = GRID, colors = null, theme = DEFAULT_THEME } = {}) {
  const T = THEMES[theme] ?? THEMES[DEFAULT_THEME], { cols, rows } = dims(grid);
  const W = M + CELL * cols, H = M + CELL * rows;
  const canvas = createCanvas(W, H), ctx = canvas.getContext('2d');
  ctx.fillStyle = T.bg; ctx.fillRect(0, 0, W, H);
  ctx.font = '14px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const sorted = [...players].sort((a, b) => (a.id < b.id ? -1 : 1));
  const colorOf = (p) => colors?.get(p.id) ?? TANK_COLORS[Math.max(0, sorted.findIndex((q) => q.id === p.id)) % TANK_COLORS.length];
  const r = me && me.x != null ? rangeOf(me) : 0, inR = (x, y) => r && x >= 0 && y >= 0 && x < cols && y < rows && dist(me, { x, y }) <= r;

  for (let i = 0; i < cols; i++) { ctx.fillStyle = T.label; ctx.fillText(COLS[i], M + i * CELL + CELL / 2, M / 2); }
  for (let j = 0; j < rows; j++) { ctx.fillStyle = T.label; ctx.fillText(String(j + 1), M / 2, M + j * CELL + CELL / 2); }
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) { ctx.fillStyle = (i + j) % 2 ? T.b : T.a; ctx.fillRect(M + i * CELL, M + j * CELL, CELL, CELL); }

  // Range: shaded in the viewer's own colour. A colour too close to the background (Black on dark, White on light) gets a
  // neutral tint of the opposite tone instead, and the edge of the area is always outlined so it stays visible.
  if (r) {
    const mc = colorOf(me), bgL = lum(T.a), close = Math.abs(lum(mc.hex) - bgL) < 0.12;
    const tint = close ? (T.dark ? '#d0d0d0' : '#202020') : mc.hex, a = detail ? 0.36 : 0.26;
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) if (inR(i, j)) { ctx.fillStyle = rgba(tint, close ? a * 0.7 : a); ctx.fillRect(M + i * CELL, M + j * CELL, CELL, CELL); }
    ctx.strokeStyle = rgba(tint, 0.95); ctx.lineWidth = 2.5;
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) if (inR(i, j)) {
      const x0 = M + i * CELL, y0 = M + j * CELL, seg = (x1, y1, x2, y2) => { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); };
      if (!inR(i, j - 1)) seg(x0, y0, x0 + CELL, y0); if (!inR(i, j + 1)) seg(x0, y0 + CELL, x0 + CELL, y0 + CELL);
      if (!inR(i - 1, j)) seg(x0, y0, x0, y0 + CELL); if (!inR(i + 1, j)) seg(x0 + CELL, y0, x0 + CELL, y0 + CELL);
    }
  }
  ctx.lineWidth = 1; ctx.strokeStyle = T.line;
  for (let i = 0; i <= cols; i++) { ctx.beginPath(); ctx.moveTo(M + i * CELL, M); ctx.lineTo(M + i * CELL, H); ctx.stroke(); }
  for (let j = 0; j <= rows; j++) { ctx.beginPath(); ctx.moveTo(M, M + j * CELL); ctx.lineTo(W, M + j * CELL); ctx.stroke(); }

  const ring = (cx, cy, rad, style, w, dash = []) => ringOn(ctx, cx, cy, rad, style, w, dash);
  sorted.forEach((p) => {
    if (p.x == null) return;
    const cx = M + p.x * CELL + CELL / 2, cy = M + p.y * CELL + CELL / 2, img = art?.get(p.id), c = colorOf(p), R = CELL / 2 - 6;
    drawToken(ctx, cx, cy, R, c, img);
    const isMe = me && p.id === me.id, inRange = r && !isMe && dist(me, p) <= r;
    if (isMe) { ring(cx, cy, CELL / 2 - 1, 'rgba(0,0,0,0.85)', 5); ring(cx, cy, CELL / 2 - 1, '#ffffff', 3); }       // solid ring: you
    else if (inRange) { ring(cx, cy, CELL / 2 - 1, 'rgba(0,0,0,0.85)', 5); ring(cx, cy, CELL / 2 - 1, '#ffffff', 3, [5, 4]); } // dashed ring: in your range (no colour, so it never clashes with a tank)
    if (!img) {
      const t = textOn(c.hex); ctx.font = 'bold 13px sans-serif'; ctx.lineWidth = 3; ctx.strokeStyle = t === '#ffffff' ? 'rgba(0,0,0,0.75)' : 'rgba(255,255,255,0.75)';
      ctx.strokeText(p.name.slice(0, 4), cx, cy); ctx.fillStyle = t; ctx.fillText(p.name.slice(0, 4), cx, cy);
    }
    if (detail && inRange) { ctx.font = 'bold 11px sans-serif'; ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 3; ctx.strokeText(`d${dist(me, p)}`, cx, cy + CELL / 2 - 6); ctx.fillText(`d${dist(me, p)}`, cx, cy + CELL / 2 - 6); }
    ctx.lineWidth = 1; ctx.font = '14px sans-serif';
  });
  return canvas.toBuffer('image/png');
}

export const renderBoard = (players, opts = {}) => draw(players, opts);
export const renderRange = (players, me, art = null, grid = GRID, colors = null, theme = DEFAULT_THEME) => draw(players, { me, detail: true, art, grid, colors, theme });
