import { Chess, type Move, type Square } from 'chess.js';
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
  if (!moves.length) {
    // A position on its own: a FEN, or a PGN that only sets up a board.
    if (!headers.FEN) throw new Error('No moves found in that PGN.');
    const startFen = checkFen(headers.FEN);
    return { headers, startFen, nodes: [{ ply: 0, fen: startFen, over: ended(new Chess(startFen)) }] };
  }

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

const ended = (c: Chess, drawn = false): Node['over'] => (c.isCheckmate() ? 'checkmate' : drawn || c.isStalemate() || c.isInsufficientMaterial() ? 'draw' : undefined);

export function makeNode(ply: number, move: Move, drawn = false, clock?: string): Node {
  return { ply, move, fen: move.after, clock, over: ended(new Chess(move.after), drawn) };
}

/** Whether the text starts with the board part of a FEN. */
export const isFen = (text: string) => /^\s*(?:[pnbrqk1-8]+\/){7}[pnbrqk1-8]+(?:\s|$)/i.test(text);

const HOME: Record<string, [Square, Square]> = { K: ['e1', 'h1'], Q: ['e1', 'a1'], k: ['e8', 'h8'], q: ['e8', 'a8'] };

/** The full FEN of a position the engine can handle. The last fields may be missing. Throws if the position is impossible. */
export function checkFen(text: string): string {
  const [board, turn = 'w', castling = 'KQkq', passant = '-', half = '0', full = '1'] = text.trim().split(/\s+/);
  const c = new Chess();
  const load = (rights: string) => c.load([board, turn.toLowerCase(), rights, passant, half, full].join(' '));
  try {
    load('-');
    // Castling needs the king and rook at home; Stockfish can't cope with rights that don't fit the board.
    const rights = [...castling].filter((r) => HOME[r]?.every((sq, i) => {
      const p = c.get(sq);
      return p?.type === (i ? 'r' : 'k') && p.color === (r < 'a' ? 'w' : 'b');
    }));
    load(rights.join('') || '-');
  } catch (e) {
    throw new Error(`That FEN isn't valid: ${(e as Error).message.replace(/^Invalid FEN: /, '')}.`);
  }
  if ([/[A-Z]/g, /[a-z]/g].some((side) => board.match(side)!.length > 16)) throw new Error("That position isn't possible: one side has more than 16 pieces.");
  const waiting = c.turn() === 'w' ? 'b' : 'w';
  if (c.isAttacked(c.findPiece({ type: 'k', color: waiting })[0], c.turn())) throw new Error(`That position isn't possible: ${waiting === 'w' ? 'White' : 'Black'} is in check, but it is ${waiting === 'w' ? 'Black' : 'White'}'s turn.`);
  return c.fen();
}

/** A position as a PGN without moves, so it is reviewed and saved like a game. */
export const fenPgn = (text: string) => `[SetUp "1"]\n[FEN "${checkFen(text)}"]\n\n*`;

/** Splits a file holding several games. */
export const splitPgn = (text: string) => text.replace(/\r/g, '').split(/\n\s*\n(?=\s*\[)/).map((s) => s.trim()).filter(Boolean);
