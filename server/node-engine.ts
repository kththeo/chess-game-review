import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { Transport } from '../src/review/engine.ts';

/** Runs Stockfish as a separate Node process. */
export function nodeTransport(build: 'stockfish-19-single' | 'stockfish-19-lite-single' = 'stockfish-19-lite-single'): Transport {
  const p = spawn(process.execPath, [fileURLToPath(new URL(`../node_modules/stockfish/bin/${build}.js`, import.meta.url))], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: p.stdout });
  return {
    send: (c) => { p.stdin.write(c + '\n'); },
    onLine: (cb) => { lines.on('line', cb); },
    onError: (cb) => { p.on('error', cb); p.on('exit', () => cb(new Error('Stockfish stopped'))); },
    close: () => { p.kill(); },
  };
}
