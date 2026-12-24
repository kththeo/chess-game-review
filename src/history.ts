import type { Game, PosEval } from './review/types';

/** A finished review. Only engine output is stored, so grading improvements apply to old reviews too. */
export interface Saved { pgn: string; quality: string; when: number; evals: PosEval[] }

const KEY = 'reviews';
const MAX = 50;

export function savedReviews(): Saved[] {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as Saved[]; } catch { return []; }
}

export const findSaved = (pgn: string, quality: string) => savedReviews().find((s) => s.pgn === pgn && s.quality === quality);

export function saveReview(pgn: string, quality: string, game: Game) {
  const evals = game.nodes.map((n) => ({ ...n.eval!, lines: n.eval!.lines.map((l) => ({ ...l, pv: l.pv.slice(0, 10) })) }));
  let list = [{ pgn, quality, when: Date.now(), evals }, ...savedReviews().filter((s) => s.pgn !== pgn)].slice(0, MAX);
  // Browsers allow about 5 MB; drop the oldest reviews until it fits.
  while (list.length) {
    try { return localStorage.setItem(KEY, JSON.stringify(list)); } catch { list = list.slice(0, -1); }
  }
}

/** Drops the oldest saved review. False when there is none left. */
export function makeRoom(): boolean {
  const list = savedReviews();
  if (!list.length) return false;
  localStorage.setItem(KEY, JSON.stringify(list.slice(0, -1)));
  return true;
}
