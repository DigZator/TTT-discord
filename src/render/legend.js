// The tank legend image used by the killfeed identity message: every tank's colour (or art), name and account.
import { createCanvas } from '@napi-rs/canvas';
import { THEMES, themeName, drawToken } from './board.js';

/** rows: [{ name, username, color: {name, hex}, img, alive }] */
export function renderLegend(rows, { theme } = {}) {
  const T = THEMES[themeName(theme)], RH = 44, W = 600, H = Math.max(1, rows.length) * RH + 16;
  const canvas = createCanvas(W, H), ctx = canvas.getContext('2d');
  ctx.fillStyle = T.bg; ctx.fillRect(0, 0, W, H); ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  const main = T.dark ? '#f2f3f5' : '#1c1c1c';
  rows.forEach((r, i) => {
    const y = 8 + i * RH + RH / 2; ctx.globalAlpha = r.alive === false ? 0.5 : 1;
    drawToken(ctx, 30, y, 14, r.color, r.img);
    ctx.font = 'bold 17px sans-serif'; ctx.fillStyle = main; const nm = r.name.slice(0, 18); ctx.fillText(nm, 58, y);
    const w = ctx.measureText(nm).width; ctx.font = '15px sans-serif'; ctx.fillStyle = T.label; ctx.fillText(`@${r.username ?? '?'}`.slice(0, 24), 58 + w + 10, y);
    ctx.textAlign = 'right'; ctx.fillText(`${r.color.name}${r.img ? ' · art' : ''}${r.alive === false ? ' · out' : ''}`, W - 14, y); ctx.textAlign = 'left'; ctx.globalAlpha = 1;
  });
  return canvas.toBuffer('image/png');
}
