import type { Color } from 'chess.js';
import type { Line, PosEval } from './types';

/** Win probability curve published by Lichess (fitted on real games). */
export const winProb = (cp: number) => 1 / (1 + Math.exp(-0.00368208 * cp));

export function lineEp(line: Line, color: Color): number {
  const white = line.mate !== undefined ? (line.mate > 0 ? 1 : 0) : winProb(line.cp ?? 0);
  return color === 'w' ? white : 1 - white;
}

/** Expected points for `color`: 1 = winning, 0.5 = equal, 0 = losing. */
export function ep(e: PosEval, turn: Color, color: Color): number {
  if (e.over === 'checkmate') return turn === color ? 0 : 1;
  if (e.over === 'draw' || !e.lines.length) return 0.5;
  return lineEp(e.lines[0], color);
}

export function formatScore(e: PosEval | undefined, turn: Color): string {
  if (!e) return '…';
  if (e.over === 'checkmate') return turn === 'w' ? '0-1' : '1-0';
  if (e.over === 'draw') return '½';
  return e.lines[0] ? formatLine(e.lines[0]) : '0.0';
}

export function formatLine(l: Line): string {
  if (l.mate !== undefined) return `${l.mate < 0 ? '-' : ''}M${Math.abs(l.mate)}`;
  const v = (l.cp ?? 0) / 100;
  return `${v > 0 ? '+' : ''}${v.toFixed(Math.abs(v) >= 10 ? 1 : 2)}`;
}
