import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Transport } from '../src/review/engine';

export function nodeTransport(): Transport {
  const p = spawn(process.execPath, ['node_modules/stockfish/bin/stockfish-19-lite-single.js'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: p.stdout });
  return {
    send: (c) => { p.stdin.write(c + '\n'); },
    onLine: (cb) => { lines.on('line', cb); },
    onError: (cb) => { p.on('error', cb); },
    close: () => { p.kill(); },
  };
}
