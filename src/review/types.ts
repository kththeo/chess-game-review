import type { Move } from 'chess.js';

/** Scores are always from White's point of view. */
export interface Line { cp?: number; mate?: number; pv: string[] }
export interface PosEval { depth: number; lines: Line[]; over?: 'checkmate' | 'draw' }

export const CLASSES = ['brilliant', 'great', 'book', 'best', 'excellent', 'good', 'forced', 'inaccuracy', 'mistake', 'miss', 'blunder'] as const;
export type MoveClass = (typeof CLASSES)[number];

export interface MoveReview {
  cls: MoveClass;
  /** Expected points (0–1) the move gave away. */
  loss: number;
  best?: string;
  opening?: string;
}

export interface Node {
  ply: number;
  fen: string;
  move?: Move;
  clock?: string;
  over?: PosEval['over'];
  eval?: PosEval;
  review?: MoveReview;
}

export interface Game {
  headers: Record<string, string>;
  startFen: string;
  nodes: Node[];
}
