// Turns crawled games (scripts/crawl-openings.mjs) into public/book/<band>.json.
// Usage: node scripts/build-explorer.mjs <games.jsonl>
// Only the bands found in the file are written; the others stay as they are.
// Output: { "<position>": "<games> <move>:<games>:<White's score in %> …" }, most played move first.
import fs from 'node:fs';
import readline from 'node:readline';
import { Chess } from 'chess.js';
import { decodeMoves } from '../src/tcn.ts';
const MIN_GAMES = 15; // fewer than this says little about how often a move is played
const MIN_SHARE = 0.005;
const PLIES = 24;
const bands = [];
// Positions repeat a lot, so remember where each move leads.
const next = new Map();
const key = (fen) => fen.split(' ').slice(0, 4).join(' ');
const start = new Chess().fen();
for await (const row of readline.createInterface({ input: fs.createReadStream(process.argv[2]) })) {
  const [band, score, tcn] = JSON.parse(row);
  const seen = (bands[band] ??= { games: 0, positions: new Map() });
  seen.games++;
  let fen = start;
  for (const m of decodeMoves(tcn).slice(0, PLIES)) {
    const uci = m.from + m.to + (m.promotion ?? '');
    const id = `${key(fen)}|${uci}`;
    let to = next.get(id);
    if (!to) {
      const mv = new Chess(fen).move(m);
      next.set(id, (to = { fen: mv.after, uci: mv.lan }));
    }
    const at = seen.positions.get(key(fen)) ?? seen.positions.set(key(fen), {}).get(key(fen));
    const s = (at[to.uci] ??= [0, 0]);
    s[0]++;
    s[1] += score / 2;
    fen = to.fen;
  }
}
fs.mkdirSync(new URL('../public/book/', import.meta.url), { recursive: true });
bands.forEach((b, i) => {
  const out = {};
  for (const [k, moves] of b.positions) {
    const total = Object.values(moves).reduce((n, [g]) => n + g, 0);
    if (total < MIN_GAMES) continue;
    const list = Object.entries(moves).filter(([, [g]]) => g / total >= MIN_SHARE && g > 1).sort((x, y) => y[1][0] - x[1][0]);
    out[k] = [total, ...list.map(([m, [g, w]]) => `${m}:${g}:${Math.round((100 * w) / g)}`)].join(' ');
  }
  const text = JSON.stringify(out);
  fs.writeFileSync(new URL(`../public/book/${i}.json`, import.meta.url), text);
  console.log(`band ${i}: ${b.games} games, ${Object.keys(out).length} positions, ${Math.round(text.length / 1024)} KB`);
});
