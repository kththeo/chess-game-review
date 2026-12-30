// Collects the opening moves of rated chess.com games for scripts/build-explorer.mjs.
// Usage: node scripts/crawl-openings.mjs <output.jsonl> [minutes] [1800-2200]
// Collects the five main rating bands, or only 1800-2200 when that is given.
// Uses chess.com's documented API, one request at a time. Player names are never written down.
import fs from 'node:fs';
const [out, minutes = '30', only] = process.argv.slice(2);
if (only && only !== '1800-2200') throw new Error('The only extra range is 1800-2200.');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(path) {
  try {
    const r = await fetch(`https://api.chess.com/pub/${path}`, { headers: { 'User-Agent': 'chess-game-review/0.1 (personal local tool)' }, signal: AbortSignal.timeout(20000) });
    if (r.status === 429) { console.log('asked to slow down, pausing'); await wait(60000); }
    return r.ok ? await r.json() : undefined;
  } catch { return undefined; }
}
// The position in this list is the number of the file in public/book/.
const BANDS = [[0, 800], [800, 1200], [1200, 1600], [1600, 2000], [2000, Infinity], [1800, 2200]];
const wanted = only ? [5] : [0, 1, 2, 3, 4];
const band = (rating) => wanted.find((i) => rating >= BANDS[i][0] && rating < BANDS[i][1]);
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w';
const PER_PLAYER = 40; // so one busy player doesn't decide what is popular
const PLIES = 24;

const queue = BANDS.map(() => []);
const seen = new Set();
const ids = new Set();
const count = BANDS.map(() => 0);
const add = (name, b) => { const k = name.toLowerCase(); if (b !== undefined && queue[b].length < 3000 && !seen.has(k)) { seen.add(k); queue[b].push(k); } };
const pick = (list) => list.splice(Math.floor(Math.random() * list.length), 1)[0];

for (const c of ['US', 'IN', 'GB', 'SE', 'BR', 'DE']) {
  const names = (await get(`country/${c}/players`))?.players ?? [];
  for (let i = 0; i < 40 && names.length; i++) add(pick(names), only ? undefined : 0);
}
for (const t of ['CM', 'NM']) {
  const names = (await get(`titled/${t}`))?.players ?? [];
  for (let i = 0; i < 40 && names.length; i++) add(pick(names), only ? 5 : 4);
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
    add(g.white.username, band(w));
    add(g.black.username, band(l));
    const k = band((w + l) / 2);
    if (k === undefined || took >= PER_PLAYER || ids.has(g.uuid)) continue;
    took++;
    ids.add(g.uuid);
    count[k]++;
    const score = g.white.result === 'win' ? 2 : g.black.result === 'win' ? 0 : 1;
    fs.appendFileSync(out, `${JSON.stringify([k, score, g.tcn.slice(0, PLIES * 2)])}\n`);
  }
  if (Date.now() - said > 60000) { said = Date.now(); console.log(new Date().toTimeString().slice(0, 8), 'games per band', count.join(' ')); }
}
console.log('done', count.join(' '));
