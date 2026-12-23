// Copies the single-threaded Stockfish builds (full and lite) to public/ so they are served as-is.
import fs from 'node:fs';
const from = new URL('../node_modules/stockfish/bin/', import.meta.url);
const to = new URL('../public/engine/', import.meta.url);
fs.mkdirSync(to, { recursive: true });
for (const [name, as] of [['stockfish-19-single', 'full'], ['stockfish-19-lite-single', 'lite']]) {
  for (const ext of ['js', 'wasm']) fs.copyFileSync(new URL(`${name}.${ext}`, from), new URL(`${as}.${ext}`, to), fs.constants.COPYFILE_FICLONE);
}
