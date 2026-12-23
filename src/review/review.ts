import type { Color } from 'chess.js';
import { classify } from './classify';
import type { EnginePool } from './engine';
import type { Game, Node } from './types';

export type Book = Record<string, string>;
const bookKey = (fen: string) => fen.split(' ').slice(0, 4).join(' ');

/** Evaluates `path[path.length - 1]`; `path` starts at the game's first position. */
export async function evaluate(path: Node[], startFen: string, depth: number, pool: EnginePool | undefined, urgent = false) {
  const n = path[path.length - 1];
  n.eval ??= n.over
    ? { depth: 0, lines: [], over: n.over }
    : await pool!.analyse({ startFen, moves: path.slice(1).map((p) => p.move!.lan), turn: n.fen.split(' ')[1] as Color, depth }, urgent);
}

/** Classifies `path`'s last move. It and the position before it must have been evaluated. */
export function reviewNode(path: Node[], book: Book) {
  const n = path[path.length - 1];
  const before = path[path.length - 2];
  if (n.review || !n.move || !n.eval || !before?.eval) return;
  const inBook = before.ply === 0 || before.review?.cls === 'book';
  n.review = classify({
    move: n.move,
    before: before.eval,
    after: n.eval,
    opening: inBook ? book[bookKey(n.fen)] : undefined,
    prev: before.move && before.review ? { move: before.move, loss: before.review.loss } : undefined,
  });
}

export async function reviewGame(game: Game, depth: number, pool: EnginePool | undefined, book: Book, onProgress: (done: number, total: number) => void) {
  let done = 0;
  await Promise.all(game.nodes.map(async (_, i) => {
    await evaluate(game.nodes.slice(0, i + 1), game.startFen, depth, pool);
    onProgress(++done, game.nodes.length);
  }));
  game.nodes.forEach((_, i) => reviewNode(game.nodes.slice(0, i + 1), book));
}

export function openingName(nodes: Node[]): string | undefined {
  return nodes.findLast((n) => n.review?.cls === 'book' && n.review.opening)?.review!.opening;
}
