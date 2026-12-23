import { Chess, type Move } from 'chess.js';
import { exchangeGain, NAME, other, VALUE } from './material';

/** "the king and the rook" if the move forks pieces it really threatens, and isn't simply lost itself. */
export function fork(move: Move): string | undefined {
  const c = new Chess(move.after);
  if (exchangeGain(c, move.to) > 0) return undefined;
  const mover = VALUE[move.promotion ?? move.piece];
  const targets = c.board().flat().filter((p) => {
    if (!p || p.color === move.color || p.type === 'p' || !c.attackers(p.square, move.color).includes(move.to)) return false;
    return p.type === 'k' || VALUE[p.type] > mover || !c.attackers(p.square, p.color).length;
  });
  if (targets.length < 2) return undefined;
  const names = targets.sort((a, b) => (VALUE[b!.type] || 100) - (VALUE[a!.type] || 100)).slice(0, 2).map((p) => NAME[p!.type]);
  return names[0] === names[1] ? `two ${names[0]}s` : `the ${names[0]} and the ${names[1]}`;
}

/** "the undefended knight on f5" for the piece a capture takes. */
export function captured(m: Move): string | undefined {
  if (!m.captured || m.captured === 'p' || m.isEnPassant()) return undefined;
  const defended = new Chess(m.before).attackers(m.to, other(m.color)).length > 0;
  return `the ${defended ? '' : 'undefended '}${NAME[m.captured]} on ${m.to}`;
}
