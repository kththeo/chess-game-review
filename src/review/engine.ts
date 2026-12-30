import type { Line, PosEval } from './types';

/** A UCI engine: send commands, receive output lines. Lets tests run Stockfish under Node. */
export interface Transport { send(cmd: string): void; onLine(cb: (line: string) => void): void; onError(cb: (e: Error) => void): void; close(): void }

const downloads = new Map<string, Promise<string>>();

/** Downloads the engine once and returns a local URL all workers share (the full networks are around 100 MB). */
export function loadNetwork(file: string): Promise<string> {
  let url = downloads.get(file);
  if (!url) {
    url = (async () => {
      const r = await fetch(`${import.meta.env.BASE_URL}engine/${file}.wasm`);
      if (!r.ok) throw new Error(`Stockfish could not be loaded (${r.status})`);
      return URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: 'application/wasm' }));
    })();
    url.catch(() => downloads.delete(file));
    downloads.set(file, url);
  }
  return url;
}

export function browserTransport(file: string, wasmUrl: string): Transport {
  // The engine script reads the location of its .wasm file from the URL hash.
  const w = new Worker(`${import.meta.env.BASE_URL}engine/${file}.js#${encodeURIComponent(wasmUrl)}`);
  return {
    send: (c) => w.postMessage(c),
    onLine: (cb) => { w.onmessage = (e) => String(e.data).split('\n').forEach(cb); },
    onError: (cb) => { w.onerror = (e) => cb(new Error(e.message || 'Stockfish failed to load')); },
    close: () => w.terminate(),
  };
}

export interface Job { startFen: string; moves: string[]; turn: 'w' | 'b'; depth: number; /** The most milliseconds to spend, if someone is waiting. */ time?: number }
interface Queued extends Job { resolve(e: PosEval): void; reject(e: Error): void }

export function parseInfo(line: string, turn: 'w' | 'b'): { depth: number; pvIndex: number; line: Line } | undefined {
  const m = /^info depth (\d+) .*?\bmultipv (\d+) score (cp|mate) (-?\d+) (?!lowerbound|upperbound).*?\bpv (.+)$/.exec(line);
  if (!m) return undefined;
  const v = Number(m[4]) * (turn === 'w' ? 1 : -1);
  return { depth: Number(m[1]), pvIndex: Number(m[2]) - 1, line: { [m[3]]: v, pv: m[5].trim().split(' ') } };
}

/** Several single-threaded engines working through one queue of positions. */
export class EnginePool {
  private queue: Queued[] = [];
  private workers: { t: Transport; job?: Queued; out: PosEval }[] = [];
  private failure?: Error;
  private timers: ReturnType<typeof setTimeout>[] = [];

  /** `lines` is how many of the best moves each search reports. */
  constructor(size: number, make: () => Transport, lines = 2) {
    for (let i = 0; i < size; i++) {
      const w = { t: make(), out: { depth: 0, lines: [] } as PosEval, job: undefined as Queued | undefined };
      this.workers.push(w);
      w.t.onError((e) => this.fail(e));
      const slow = setTimeout(() => this.fail(new Error('Stockfish did not start. Try fewer engines at once, or Stockfish 19 Lite.')), 60000);
      this.timers.push(slow);
      w.t.onLine((line) => {
        if (line.startsWith('uciok')) clearTimeout(slow);
        if (!w.job) return;
        const info = parseInfo(line, w.job.turn);
        if (info) {
          w.out.depth = info.depth;
          w.out.lines[info.pvIndex] = info.line;
        } else if (line.startsWith('bestmove')) {
          const { job, out } = w;
          w.job = undefined;
          job.resolve({ depth: out.depth, lines: out.lines.filter(Boolean) });
          this.pump();
        }
      });
      w.t.send('uci');
      w.t.send(`setoption name MultiPV value ${lines}`);
      w.t.send('setoption name Hash value 32');
    }
  }

  analyse(job: Job, urgent = false): Promise<PosEval> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.queue[urgent ? 'unshift' : 'push']({ ...job, resolve, reject });
      this.pump();
    });
  }

  close() {
    this.timers.forEach(clearTimeout);
    this.fail(new Error('Engine closed'));
    this.workers.forEach((w) => w.t.close());
  }

  private fail(e: Error) {
    this.failure = e;
    for (const j of [...this.queue, ...this.workers.map((w) => w.job)]) j?.reject(e);
    this.queue = [];
    this.workers.forEach((w) => { w.job = undefined; });
  }

  private pump() {
    for (const w of this.workers) {
      if (w.job) continue;
      const job = this.queue.shift();
      if (!job) return;
      w.job = job;
      w.out = { depth: 0, lines: [] };
      // A fresh hash per position keeps results identical from run to run.
      w.t.send('ucinewgame');
      w.t.send(`position fen ${job.startFen}${job.moves.length ? ` moves ${job.moves.join(' ')}` : ''}`);
      // The time limit only matters in rare positions where the search explodes.
      w.t.send(`go depth ${job.depth} movetime ${job.time ?? (job.depth > 20 ? 180000 : 20000)}`);
    }
  }
}

/** An engine that plays one game at about the given rating, by making human-sized mistakes. */
export class Opponent {
  private t: Transport;
  private failure?: Error;
  private waiting?: { resolve(uci: string): void; reject(e: Error): void };

  /** `elo` is on Stockfish's own scale, from 1320 up. */
  constructor(t: Transport, elo: number) {
    this.t = t;
    t.onError((e) => this.fail(e));
    t.onLine((line) => {
      const move = /^bestmove (\S+)/.exec(line)?.[1];
      if (move) { this.waiting?.resolve(move); this.waiting = undefined; }
    });
    for (const c of ['uci', 'setoption name UCI_LimitStrength value true', `setoption name UCI_Elo value ${elo}`, 'ucinewgame']) t.send(c);
  }

  /** Its move after these ones, played from the starting position. */
  move(moves: string[]): Promise<string> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.waiting = { resolve, reject };
      this.t.send(`position startpos${moves.length ? ` moves ${moves.join(' ')}` : ''}`);
      this.t.send('go movetime 300');
    });
  }

  close() { this.fail(new Error('Engine closed')); this.t.close(); }

  private fail(e: Error) { this.failure = e; this.waiting?.reject(e); this.waiting = undefined; }
}
