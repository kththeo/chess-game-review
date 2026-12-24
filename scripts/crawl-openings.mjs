// Collects the opening moves of rated chess.com games for scripts/build-explorer.mjs.
// Usage: node scripts/crawl-openings.mjs <output.jsonl> [minutes]
// Uses chess.com's documented API, one request at a time. Player names are never written down.
import fs from 'node:fs';
const [out, minutes = '30'] = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(path) {
  try {
    const r = await fetch(`https://api.chess.com/pub/${path}`, { headers: { 'User-Agent': 'chess-game-review/0.1 (personal local tool)' }, signal: AbortSignal.timeout(20000) });
    if (r.status === 429) { console.log('asked to slow down, pausing'); await wait(60000); }
    return r.ok ? await r.json() : undefined;
  } catch { return undefined; }
}
export const BANDS = [0, 800, 1200, 1600, 2000];
const band = (rating) => BANDS.findLastIndex((b) => rating >= b);
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w';
const PER_PLAYER = 40; // so one busy player doesn't decide what is popular
const PLIES = 24;

const queue = BANDS.map(() => []);
const seen = new Set();
const ids = new Set();
const count = BANDS.map(() => 0);
const add = (name, rating) => { const k = name.toLowerCase(); if (!seen.has(k)) { seen.add(k); queue[band(rating)].push(k); } };
const pick = (list) => list.splice(Math.floor(Math.random() * list.length), 1)[0];

for (const c of ['US', 'IN', 'GB', 'SE', 'BR', 'DE']) {
  const names = (await get(`country/${c}/players`))?.players ?? [];
  for (let i = 0; i < 40 && names.length; i++) add(pick(names), 0);
}
for (const t of ['CM', 'NM']) {
  const names = (await get(`titled/${t}`))?.players ?? [];
  for (let i = 0; i < 40 && names.length; i++) add(pick(names), 2000);
}

const end = Date.now() + Number(minutes) * 60000;
let said = 0;
while (Date.now() < end) {
  // Next, a player from the band with the fewest games so far.
  const b = count.map((n, i) => [n, i]).filter(([, i]) => queue[i].length).sort((x, y) => x[0] - y[0])[0]?.[1];
  if (b === undefined) break;
  const user = pick(queue[b]);
  const months = (await get(`player/${user}/games/archives`))?.archives;
  if (!months?.length) continue;
  const games = (await get(months.at(-1).split('/pub/')[1]))?.games ?? [];
  let took = 0;
  for (const g of games.reverse()) {
    if (g.rules !== 'chess' || !g.rated || !['rapid', 'blitz'].includes(g.time_class) || !g.tcn || g.tcn.length < 12) continue;
    if (g.initial_setup && !g.initial_setup.startsWith(START)) continue;
    const [w, l] = [g.white.rating, g.black.rating];
    if (Math.abs(w - l) > 400) continue;
    if (queue[band(w)].length < 3000) add(g.white.username, w);
    if (queue[band(l)].length < 3000) add(g.black.username, l);
    if (took >= PER_PLAYER || ids.has(g.uuid)) continue;
    took++;
    ids.add(g.uuid);
    const k = band((w + l) / 2);
    count[k]++;
    const score = g.white.result === 'win' ? 2 : g.black.result === 'win' ? 0 : 1;
    fs.appendFileSync(out, `${JSON.stringify([k, score, g.tcn.slice(0, PLIES * 2)])}\n`);
  }
  if (Date.now() - said > 60000) { said = Date.now(); console.log(new Date().toTimeString().slice(0, 8), 'games per band', count.join(' ')); }
}
console.log('done', count.join(' '));
