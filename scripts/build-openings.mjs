// Builds src/data/openings.json from the CC0 lichess-org/chess-openings TSV files.
// Usage: npm run openings            (downloads)
//        npm run openings -- <dir>   (reads a.tsv … e.tsv from a folder)
// Output: { "<position>": "<ECO> <name>" }, or "" for unnamed positions on the way to a named one.
import fs from 'node:fs';
import { Chess } from 'chess.js';
const dir = process.argv[2];
const out = {};
for (const f of 'abcde') {
  const text = dir
    ? fs.readFileSync(`${dir}/${f}.tsv`, 'utf8')
    : await (await fetch(`https://raw.githubusercontent.com/lichess-org/chess-openings/master/${f}.tsv`)).text();
  for (const row of text.trim().split('\n').slice(1)) {
    const [eco, name, pgn] = row.split('\t');
    const c = new Chess();
    let key = '';
    for (const san of pgn.replace(/\d+\.+\s*/g, '').trim().split(/\s+/)) {
      c.move(san);
      key = c.fen().split(' ').slice(0, 4).join(' ');
      out[key] ??= '';
    }
    out[key] = `${eco} ${name}`;
  }
}
fs.writeFileSync(new URL('../src/data/openings.json', import.meta.url), JSON.stringify(out));
console.log(Object.keys(out).length, 'book positions');
