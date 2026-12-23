// Copies the single-threaded Stockfish builds to public/ so they are served as-is.
import fs from 'node:fs';
const modules = new URL('../node_modules/', import.meta.url);
const to = new URL('../public/engine/', import.meta.url);
fs.mkdirSync(to, { recursive: true });
for (const [name, as] of [['stockfish/bin/stockfish-19-single', 'full'], ['stockfish/bin/stockfish-19-lite-single', 'lite'], ['stockfish18/bin/stockfish-18-single', 'sf18']]) {
  for (const ext of ['js', 'wasm']) fs.copyFileSync(new URL(`${name}.${ext}`, modules), new URL(`${as}.${ext}`, to), fs.constants.COPYFILE_FICLONE);
}
