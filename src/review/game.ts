import { Chess, type Move } from 'chess.js';
import type { Game, Node } from './types';

export function parseGame(pgn: string): Game {
  const c = new Chess();
  try {
    c.loadPgn(pgn.trim());
  } catch (e) {
    const why = (e as Error).message;
    throw new Error(/^invalid move/i.test(why) ? `That PGN contains an illegal move (${why}).` : "That doesn't look like a valid PGN.");
  }
  const headers = c.getHeaders();
  const variant = headers.Variant?.toLowerCase();
  if (variant && !['standard', 'from position', 'chess'].includes(variant)) throw new Error(`Only standard chess is supported, not ${headers.Variant}.`);
  const moves = c.history({ verbose: true });
  if (!moves.length) throw new Error('No moves found in that PGN.');

  const clocks = new Map(c.getComments().map(({ fen, comment }) => [fen, /\[%clk ([\d:.]+)\]/.exec(comment)?.[1]]));
  const startFen = moves[0].before;
  const replay = new Chess(startFen);
  const nodes: Node[] = [{ ply: 0, fen: startFen }];
  for (const [i, m] of moves.entries()) {
    replay.move(m.san);
    nodes.push(makeNode(i + 1, m, i === moves.length - 1 && replay.isDraw(), clocks.get(m.after)));
  }
  return { headers, startFen, nodes };
}

export function makeNode(ply: number, move: Move, drawn = false, clock?: string): Node {
  const c = new Chess(move.after);
  const over = c.isCheckmate() ? 'checkmate' : drawn || c.isStalemate() || c.isInsufficientMaterial() ? 'draw' : undefined;
  return { ply, move, fen: move.after, clock, over };
}

/** Splits a file holding several games. */
export const splitPgn = (text: string) => text.replace(/\r/g, '').split(/\n\s*\n(?=\s*\[)/).map((s) => s.trim()).filter(Boolean);
