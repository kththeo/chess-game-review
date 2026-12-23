import { Chess, type Color, type Move, type PieceSymbol, type Square } from 'chess.js';

export const VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
export const NAME: Record<PieceSymbol, string> = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
export const other = (c: Color): Color => (c === 'w' ? 'b' : 'w');

export function balance(fen: string, color: Color): number {
  let n = 0;
  for (const ch of fen.split(' ')[0]) {
    const v = VALUE[ch.toLowerCase() as PieceSymbol];
    if (v) n += (ch === ch.toUpperCase()) === (color === 'w') ? v : -v;
  }
  return n;
}

const gainOf = (m: Move) => (m.captured ? VALUE[m.captured] : 0) + (m.promotion ? VALUE[m.promotion] - 1 : 0);

/** What the side to move nets by starting an exchange on `sq` (0 if not worth it). Legal moves only, so pins count. */
export function exchangeGain(c: Chess, sq: Square): number {
  if (!c.attackers(sq, c.turn()).length) return 0;
  const caps = c.moves({ verbose: true }).filter((m) => m.to === sq && m.captured);
  if (!caps.length) return 0;
  caps.sort((a, b) => (VALUE[a.piece] || 100) - (VALUE[b.piece] || 100) || gainOf(b) - gainOf(a));
  const m = caps[0];
  c.move(m);
  const net = gainOf(m) - exchangeGain(c, sq);
  c.undo();
  return Math.max(0, net);
}

export interface Sacrifice { piece: PieceSymbol; square: Square; net: number }

/** The piece `move` newly offers for more than it captured, if any. Pieces that were already hanging don't count. */
export function findSacrifice(move: Move): Sacrifice | undefined {
  const c = new Chess(move.after);
  const passed = move.before.split(' ');
  passed[1] = other(move.color);
  passed[3] = '-';
  const earlier = new Chess(passed.join(' '), { skipValidation: true });
  let worst: Sacrifice | undefined;
  for (const p of c.board().flat()) {
    if (!p || p.color !== move.color || p.type === 'p' || p.type === 'k') continue;
    const net = exchangeGain(c, p.square) - gainOf(move);
    if (net < 2 || net <= (worst?.net ?? 0)) continue;
    if (p.square === move.to || exchangeGain(earlier, p.square) < 2) worst = { piece: p.type, square: p.square, net };
  }
  return worst;
}

/** Material change for `color` along an engine line, measured where captures have settled. */
export function lineMaterial(fen: string, pv: string[], color: Color, maxPlies = 8): number {
  const c = new Chess(fen);
  const start = balance(fen, color);
  let settled = 0;
  for (let i = 0; i < Math.min(pv.length, maxPlies); i++) {
    const m = play(c, pv[i]);
    if (!m) break;
    const next = pv[i + 1];
    if (next && !c.get(next.slice(2, 4) as Square)) settled = balance(m.after, color) - start;
  }
  return settled;
}

export function play(c: Chess, uci: string): Move | undefined {
  try {
    return c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  } catch {
    return undefined;
  }
}
