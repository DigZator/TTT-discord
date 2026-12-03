import "./strict.mjs";
// Victory Board: pure formatter + the store hook that repaints after score writes. Run: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { rankScores, formatVictoryBoard } from '../src/discord/victory/format.js';
import { Store } from '../src/store/store.js';

const row = (name, total, extra = {}) => ({ name, victory: 0, placement: total, total, games: 1, ...extra });

test('ranking: sorted by total, ties share a rank, next rank skips', () => {
  const r = rankScores([row('B', 50), row('A', 100), row('C', 50), row('D', 12)]);
  assert.deepEqual(r.map((x) => [x.name, x.rank]), [['A', 1], ['B', 2], ['C', 2], ['D', 4]]);
});

test('format: medals, singular/plural games, markdown stripped from names', () => {
  const t = formatVictoryBoard([row('Al*pha', 100, { games: 1 }), row('Bee', 30, { victory: 30, placement: 0, games: 2 })]);
  const [l1, l2] = t.split('\n');
  assert.match(l1, /^🥇 \*\*Alpha\*\* — 100 pts \(0 victory \+ 100 placement · 1 game\)$/);
  assert.match(l2, /^🥈 \*\*Bee\*\* — 30 pts \(30 victory \+ 0 placement · 2 games\)$/);
});

test('format: empty board has a placeholder', () => {
  assert.match(formatVictoryBoard([]), /No games have been scored yet/);
});

test('format: very long boards are cut to fit one embed', () => {
  const rows = Array.from({ length: 400 }, (_, i) => row(`Player ${i}`, 400 - i));
  const t = formatVictoryBoard(rows);
  assert.ok(t.length <= 4000, `length ${t.length}`);
  assert.match(t, /…and \d+ more\./);
});

test('store: onScoresSaved fires once, after every score write', async () => {
  const s = new Store(), order = [];
  s._queryAll = async () => []; // nobody on the board yet
  s.n = { pages: { create: async () => { order.push('write'); }, update: async () => { order.push('write'); } } };
  s.onScoresSaved = async () => { order.push('saved'); };
  s.addScores([['1', 'A', 0, 100], ['2', 'B', 0, 50]]);
  while (s.running || s.jobs.length) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(order, ['write', 'write', 'saved']);
});
