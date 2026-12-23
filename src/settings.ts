export interface Engine { label: string; note: string; /** Files public/engine/<file>.js and .wasm. */ file: string; /** Engines run at once unless the user chooses. */ auto: number }

export const ENGINES: Record<string, Engine> = {
  sf19: { label: 'Stockfish 19', note: 'Newest and strongest. 99 MB download the first time.', file: 'full', auto: 4 },
  sf18: { label: 'Stockfish 18', note: 'The version chess.com says its Game Review uses. 113 MB download the first time.', file: 'sf18', auto: 4 },
  lite: { label: 'Stockfish 19 Lite', note: 'Small and quick, a little weaker. Best for phones.', file: 'lite', auto: 6 },
};
export const DEPTHS: Record<number, string> = { 12: 'quick look', 14: 'fast', 16: 'standard', 18: 'thorough', 20: 'deep', 22: 'very deep', 24: 'slow', 26: 'very slow', 28: 'extremely slow' };

const cores = navigator.hardwareConcurrency || 4;
/** 0 means automatic. */
export const WORKERS = [0, 1, 2, 3, 4, 6, 8, 10, 12, 16].filter((n) => n <= cores);

export interface Settings { engine: string; depth: number; workers: number }

/** Names one combination of engine and depth; saved reviews are filed under it. */
export const reviewKey = (s: Settings) => `${s.engine}-${s.depth}`;

const OLD: Record<string, string> = { fast: 'lite-16', standard: 'sf19-16', deep: 'sf19-20' };
export function parseKey(key: string): { engine: string; depth: number } | undefined {
  const [engine, depth] = (OLD[key] ?? key).split('-');
  return engine in ENGINES && Number(depth) in DEPTHS ? { engine, depth: Number(depth) } : undefined;
}

export function loadSettings(): Settings {
  const saved = parseKey(localStorage.getItem('review') ?? localStorage.getItem('quality') ?? '');
  const workers = Number(localStorage.getItem('workers'));
  // The full networks are too big a download for a phone by default.
  const engine = matchMedia('(pointer: coarse)').matches ? 'lite' : 'sf19';
  return { ...(saved ?? { engine, depth: 16 }), workers: WORKERS.includes(workers) ? workers : 0 };
}

export function storeSettings(s: Settings) {
  localStorage.setItem('review', reviewKey(s));
  localStorage.setItem('workers', String(s.workers));
}

export const workerCount = (s: Settings) => s.workers || Math.max(1, Math.min(ENGINES[s.engine].auto, cores - 2));
