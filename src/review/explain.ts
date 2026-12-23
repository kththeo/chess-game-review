import { Chess, type Color } from 'chess.js';
import { findSacrifice, lineMaterial, NAME, other, play } from './material';
import { ep } from './score';
import { captured, fork } from './tactics';
import type { MoveClass, Node } from './types';

export const LABEL: Record<MoveClass, string> = {
  brilliant: 'Brilliant', great: 'Great move', book: 'Book', best: 'Best', excellent: 'Excellent', good: 'Good',
  forced: 'Forced', inaccuracy: 'Inaccuracy', mistake: 'Mistake', miss: 'Miss', blunder: 'Blunder',
};
const PHRASE: Record<MoveClass, string> = {
  brilliant: 'is brilliant!', great: 'is a great move', book: 'is a book move', best: 'is the best move', excellent: 'is excellent', good: 'is good',
  forced: 'is forced', inaccuracy: 'is an inaccuracy', mistake: 'is a mistake', miss: 'is a miss', blunder: 'is a blunder',
};
const side = (c: Color) => (c === 'w' ? 'White' : 'Black');
const worth = (n: number) => (n >= 8 ? "a queen's worth of material" : n >= 5 ? "a rook's worth of material" : n >= 3 ? 'a piece' : 'material');

export function sanLine(fen: string, pv: string[], max = 10): { san: string; label: string }[] {
  const c = new Chess(fen);
  const out: { san: string; label: string }[] = [];
  for (const uci of pv.slice(0, max)) {
    const no = c.moveNumber();
    const white = c.turn() === 'w';
    const m = play(c, uci);
    if (!m) break;
    out.push({ san: m.san, label: white ? `${no}.` : out.length ? '' : `${no}…` });
  }
  return out;
}

export const headline = (n: Node) => `${n.move!.san} ${PHRASE[n.review!.cls]}`;

export function explain(n: Node, before: Node): string {
  const { move, review } = n;
  if (!move || !review || !n.eval || !before.eval) return '';
  const me = move.color;
  const opp = other(me);
  const top = before.eval.lines[0];
  const reply = n.eval.lines[0];
  const best = top ? sanLine(before.fen, top.pv, 1)[0]?.san : undefined;
  const mateFor = (mate: number | undefined, c: Color) => (mate !== undefined && mate > 0 === (c === 'w') ? Math.abs(mate) : 0);
  const after = ep(n.eval, opp, me);

  if (n.over === 'checkmate') return `Checkmate. ${side(me)} wins.`;

  switch (review.cls) {
    case 'book':
      return review.opening ? review.opening.slice(4) : 'A known opening move.';
    case 'forced':
      return 'The only legal move.';
    case 'brilliant': {
      const s = findSacrifice(move)!;
      return `${side(me)} offers the ${NAME[s.piece]} on ${s.square}, and the engine agrees it works.`;
    }
    case 'great':
      return after >= 0.7 ? `The only move that keeps ${side(me)} winning.` : `The only move that holds the position for ${side(me)}.`;
    case 'best': {
      const mate = mateFor(top?.mate, me);
      if (mate) return `Keeps a forced mate on the board (mate in ${mate}).`;
      if (move.captured && before.move?.captured && before.move.to === move.to) return `Recaptures on ${move.to}.`;
      const gain = top ? lineMaterial(before.fen, top.pv, me) : 0;
      const forked = fork(move);
      if (forked) return `Forks ${forked}.`;
      return gain >= 2 ? `Wins ${worth(gain)}.` : "Stockfish's top choice here.";
    }
    case 'excellent':
    case 'good':
      return best ? `${review.cls === 'excellent' ? 'Nearly as strong as' : 'Fine, though a bit weaker than'} ${best}.` : '';
  }

  // Inaccuracy, mistake, miss or blunder: say what went wrong, most concrete reason first.
  const missedMate = mateFor(top?.mate, me);
  const allowedMate = mateFor(reply?.mate, opp);
  const replySan = reply ? sanLine(n.fen, reply.pv, 1)[0]?.san : undefined;
  if (allowedMate) return `This allows ${replySan}, with a forced mate in ${allowedMate}.`;
  if (missedMate) return `${side(me)} had a forced mate in ${missedMate}, starting with ${best}.`;
  if (n.over === 'draw') return `This ends the game in a draw. ${best} was better.`;
  const played = lineMaterial(before.fen, [move.lan, ...(reply?.pv ?? [])], me);
  const could = top ? lineMaterial(before.fen, top.pv, me) : 0;
  const replyMove = reply && play(new Chess(n.fen), reply.pv[0]);
  const bestMove = top && play(new Chess(before.fen), top.pv[0]);
  if (played <= -2 && could - played >= 2) {
    const taken = replyMove && captured(replyMove);
    if (taken) return `This lets ${side(opp)} take ${taken}. ${best} was better.`;
    const forked = replyMove && fork(replyMove);
    if (forked) return `This allows ${replySan}, forking ${forked}. ${best} was better.`;
    return `This loses ${worth(-played)} after ${replySan}. ${best} was better.`;
  }
  if (could >= 2 && could - played >= 2) {
    const taken = bestMove && captured(bestMove);
    if (taken) return `${side(me)} could have taken ${taken} with ${best}.`;
    const forked = bestMove && fork(bestMove);
    return forked ? `${best} would have forked ${forked}.` : `${best} would have won ${worth(could)}.`;
  }
  const had = ep(before.eval, me, me);
  const answer = replySan ? ` after ${replySan}` : '';
  if (had >= 0.7 && after < 0.62) return `This lets the winning advantage slip${answer}. ${best} was better.`;
  if (had > 0.3 && after <= 0.3) return `This leaves ${side(me)} in serious trouble${answer}. ${best} was better.`;
  if (had >= 0.55 && after < 0.55) return `This gives away ${side(me)}'s advantage${answer}. ${best} was better.`;
  return `This makes ${side(me)}'s position worse${answer}. ${best} was better.`;
}
