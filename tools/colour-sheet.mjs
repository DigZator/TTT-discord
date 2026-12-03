// Renders all 16 tank colours (plain and with art) plus a range-shading test on each candidate board background.
// Usage: node tools/colour-sheet.mjs [out.png]
import { createCanvas, loadImage } from '@napi-rs/canvas';
import fs from 'node:fs';
import { renderBoard, THEMES } from '../src/render/board.js';
import { TANK_COLORS } from '../src/engine/colors.js';

const fakeArt = (i) => { const c = createCanvas(64, 64), x = c.getContext('2d'); const g = x.createLinearGradient(0, 0, 64, 64); g.addColorStop(0, `hsl(${i * 47},35%,45%)`); g.addColorStop(1, `hsl(${i * 47 + 90},40%,25%)`); x.fillStyle = g; x.fillRect(0, 0, 64, 64); x.fillStyle = 'rgba(255,255,255,.8)'; x.fillRect(22, 22, 20, 20); return c; };
const colors = new Map(), tanks = TANK_COLORS.map((c, i) => { const id = `t${String(i).padStart(2, '0')}`; colors.set(id, c); return { id, name: c.name, x: i % 8, y: Math.floor(i / 8) }; });
const art = new Map(tanks.map((t, i) => [t.id, fakeArt(i)]));
const artTanks = tanks.map((t) => ({ ...t, y: t.y + 2 }));
const panels = [];
for (const theme of Object.keys(THEMES)) {
  const plain = await loadImage(renderBoard(tanks, { grid: { cols: 8, rows: 2 }, colors, theme }));
  const withArt = await loadImage(renderBoard(artTanks.map((t) => ({ ...t, y: t.y - 2 })), { grid: { cols: 8, rows: 2 }, colors, art, theme }));
  const range = [];
  for (const who of ['Black', 'White', 'Yellow']) {
    const k = TANK_COLORS.findIndex((c) => c.name === who), me = { id: `t${String(k).padStart(2, '0')}`, name: who, x: 2, y: 2 };
    const others = [{ id: 't05', name: 'Red', x: 3, y: 2 }, { id: 't06', name: 'Orange', x: 2, y: 4 }, { id: 't10', name: 'Cyan', x: 6, y: 2 }];
    range.push(await loadImage(renderBoard([me, ...others], { me, grid: { cols: 8, rows: 5 }, colors, theme })));
  }
  panels.push({ theme, plain, withArt, range });
}
const w = panels[0].plain.width, rh = panels[0].range[0].height, ph = panels[0].plain.height;
const H = panels.length * (30 + ph * 2 + 10 + rh + 20);
const sheet = createCanvas(w * 3 + 20, H), x = sheet.getContext('2d');
x.fillStyle = '#ffffff'; x.fillRect(0, 0, sheet.width, H); x.font = 'bold 18px sans-serif'; x.textBaseline = 'top';
let y = 0;
for (const p of panels) {
  x.fillStyle = '#000'; x.fillText(`${p.theme}: plain | with art (rows 1-2) · range test: Black, White, Yellow`, 8, y + 6); y += 30;
  x.drawImage(p.plain, 0, y); x.drawImage(p.withArt, w + 10, y); y += ph + 10;
  p.range.forEach((r, i) => x.drawImage(r, i * (w + 10), y)); y += rh + 20;
}
fs.writeFileSync(process.argv[2] ?? 'colour-sheet.png', sheet.toBuffer('image/png'));
console.log('written', sheet.width, 'x', H);
