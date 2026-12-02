// Renders the public 16x16 battlefield (living tank positions only) as a PNG.
// renderBoard(players, { me })  - optional: shades the viewer's range and rings tanks inside it.
// renderRange(players, me)      - same grid, range diamond emphasised with distances on tanks in range.
import { createCanvas } from '@napi-rs/canvas';
import { GRID, COLS, rangeOf } from '../engine/index.js';

const CELL = 44, M = 30;
const dist = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

function draw(players, { me = null, detail = false, art = null } = {}) {
  const size = M + CELL * GRID;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#1e2124'; ctx.fillRect(0, 0, size, size);
  ctx.font = '14px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const r = me && me.x != null ? rangeOf(me) : 0;

  for (let i = 0; i < GRID; i++) {
    ctx.fillStyle = '#9aa0a6';
    ctx.fillText(COLS[i], M + i * CELL + CELL / 2, M / 2);
    ctx.fillText(String(i + 1), M / 2, M + i * CELL + CELL / 2);
    for (let j = 0; j < GRID; j++) {
      ctx.fillStyle = (i + j) % 2 ? '#2b2f33' : '#25292d';
      ctx.fillRect(M + i * CELL, M + j * CELL, CELL, CELL);
      if (r && dist(me, { x: i, y: j }) <= r) {
        ctx.fillStyle = detail ? 'rgba(88,101,242,0.35)' : 'rgba(88,101,242,0.22)';
        ctx.fillRect(M + i * CELL, M + j * CELL, CELL, CELL);
      }
    }
  }
  ctx.strokeStyle = '#3a3f44';
  for (let i = 0; i <= GRID; i++) {
    ctx.beginPath(); ctx.moveTo(M + i * CELL, M); ctx.lineTo(M + i * CELL, size); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(M, M + i * CELL); ctx.lineTo(size, M + i * CELL); ctx.stroke();
  }

  [...players].sort((a, b) => (a.id < b.id ? -1 : 1)).forEach((p, n) => {
    if (p.x == null) return;
    const cx = M + p.x * CELL + CELL / 2, cy = M + p.y * CELL + CELL / 2;
    const img = art?.get(p.id), rad = CELL / 2 - 4;
    if (img) { // display art replaces the coloured circle
      ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.clip();
      ctx.drawImage(img, cx - rad, cy - rad, rad * 2, rad * 2); ctx.restore();
    } else {
      ctx.fillStyle = `hsl(${Math.round((n * 137.5) % 360)}, 70%, 55%)`;
      ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.fill();
    }
    const isMe = me && p.id === me.id, inRange = r && !isMe && dist(me, p) <= r;
    if (isMe || inRange) {
      ctx.strokeStyle = isMe ? '#ffffff' : '#ed4245'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(cx, cy, CELL / 2 - 2, 0, Math.PI * 2); ctx.stroke(); ctx.lineWidth = 1;
    }
    if (!img) { ctx.fillStyle = '#111'; ctx.font = 'bold 13px sans-serif'; ctx.fillText(p.name.slice(0, 4), cx, cy); }
    if (detail && inRange) { ctx.font = 'bold 11px sans-serif'; ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 3; ctx.strokeText(`d${dist(me, p)}`, cx, cy + CELL / 2 - 6); ctx.fillText(`d${dist(me, p)}`, cx, cy + CELL / 2 - 6); ctx.lineWidth = 1; }
    ctx.font = '14px sans-serif';
  });
  return canvas.toBuffer('image/png');
}

export const renderBoard = (players, opts = {}) => draw(players, opts);
export const renderRange = (players, me, art = null) => draw(players, { me, detail: true, art });
