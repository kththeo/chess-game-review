import type { Color } from 'chess.js';
import { ep } from './score';
import type { Game, Node } from './types';

// Accuracy per move and per game as published by Lichess (chess.com's own CAPS formula is not public).
const moveAccuracy = (loss: number) => Math.min(100, Math.max(0, 103.1668 * Math.exp(-0.04354 * loss * 100) - 3.1669));

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const stdev = (xs: number[]) => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2))); };

export type Phase = 'opening' | 'middlegame' | 'endgame';

export function phases(game: Game): Phase[] {
  let phase: Phase = 'opening';
  return game.nodes.map((n) => {
    const board = n.fen.split(' ')[0];
    const pieces = board.replace(/[^nbrqNBRQ]/g, '').length;
    if (pieces <= 6) phase = 'endgame';
    else if (phase === 'opening' && n.ply > 0 && n.review?.cls !== 'book' && (n.ply > 20 || pieces <= 10)) phase = 'middlegame';
    return phase;
  });
}

export function accuracy(game: Game, color: Color, include: (n: Node) => boolean = () => true): number | undefined {
  const wins = game.nodes.map((n) => 100 * (n.eval ? ep(n.eval, n.fen.split(' ')[1] as Color, 'w') : 0.5));
  const size = Math.max(2, Math.min(8, Math.floor((game.nodes.length - 1) / 10)));
  const accs: number[] = [];
  const weights: number[] = [];
  for (const n of game.nodes) {
    if (!n.move || !n.review || n.move.color !== color || !include(n)) continue;
    const end = Math.max(size, n.ply + 1);
    accs.push(moveAccuracy(n.review.loss));
    weights.push(Math.min(12, Math.max(0.5, stdev(wins.slice(end - size, end)))));
  }
  if (!accs.length) return undefined;
  const weighted = accs.reduce((s, a, i) => s + a * weights[i], 0) / weights.reduce((a, b) => a + b, 0);
  const harmonic = accs.length / accs.reduce((s, a) => s + 1 / Math.max(1, a), 0);
  return (weighted + harmonic) / 2;
}
