import { Chess, type Move } from 'chess.js';
import { exchangeGain, findSacrifice, other, VALUE } from './material';
import { ep, lineEp } from './score';
import type { MoveClass, MoveReview, PosEval } from './types';

/** Expected-points bands chess.com publishes for its Game Review. */
export const BANDS: [number, MoveClass][] = [[0.02, 'excellent'], [0.05, 'good'], [0.1, 'inaccuracy'], [0.2, 'mistake'], [Infinity, 'blunder']];

// chess.com only describes the special classes in words; these cut-offs are our reading of them.
const WINNING = 0.7;
const LOSING = 0.3;
const COMPLETELY_WINNING = 0.93;
const CRITICAL_GAP = 0.15;

export interface ClassifyInput {
  move: Move;
  before: PosEval;
  after: PosEval;
  /** Set (possibly to '') when the game is still in known opening theory. */
  opening?: string;
  /** The opponent's previous move, if any. */
  prev?: { move: Move; loss: number };
}

const outcome = (p: number) => (p >= WINNING ? 2 : p > LOSING ? 1 : 0);

export function classify({ move, before, after, opening, prev }: ClassifyInput): MoveReview {
  const me = move.color;
  const best = before.lines[0]?.pv[0];
  const epBest = ep(before, me, me);
  const epAfter = ep(after, other(me), me);
  const isBest = move.lan === best || after.over === 'checkmate';
  const loss = isBest ? 0 : Math.max(0, epBest - epAfter);
  const result = (cls: MoveClass): MoveReview => ({ cls, loss, best, opening });

  if (opening !== undefined) return result('book');
  if (new Chess(move.before).moves().length === 1) return result('forced');
  if (after.over === 'checkmate') return result('best');

  const second = before.lines[1] ? lineEp(before.lines[1], me) : epBest;
  // What the player would have had without this move.
  const alternative = isBest ? second : epBest;

  if (loss <= 0.02 && epAfter >= 0.45 && alternative < COMPLETELY_WINNING && findSacrifice(move)) return result('brilliant');

  if (isBest) {
    // If the evaluation drops right after the "best" move, the engine had misjudged it: no praise.
    const critical = epBest - second >= CRITICAL_GAP && outcome(epBest) > outcome(second) && epBest - epAfter < 0.1;
    return result(critical && !isObvious(move, prev?.move) ? 'great' : 'best');
  }

  const chance = (prev && prev.loss >= 0.1) || (before.lines[0]?.mate !== undefined && epBest === 1);
  if (loss >= 0.1 && chance && epBest >= WINNING && epAfter >= 0.45) return result('miss');

  return result(BANDS.find(([max]) => loss <= max)![1]);
}

/** Recaptures, free pieces and check evasions with hardly any choice may be the only good move, but they aren't hard to find. */
function isObvious(move: Move, prev?: Move): boolean {
  const c = new Chess(move.before);
  if (c.isCheck() && c.moves().length <= 3) return true;
  if (!move.captured) return false;
  if (prev?.captured && prev.to === move.to) return true;
  return VALUE[move.captured] >= 3 && exchangeGain(c, move.to) >= 3;
}
