import type { Color } from 'chess.js';
import { ep } from './score';
import type { Game, Node, PosEval } from './types';

// Fitted on 1,009 rated chess.com games (both players, rated 100–3200) with cross-validation; see the README.
// Estimated from the moves alone, the typical error is about 400 points.
const FIT = { base: 1026.73, cpLoss: -167.09, best: 906.65, liveLoss: -298.56, book: 68.28, rapid: -521.38 };
/** What that formula gives on average for a player rated r: one game pulls the estimate towards the middle. */
const typical = (r: number) => 843.85 + 0.551981 * r - 3.78691e-5 * r * r;
const MIN_MOVES = 10;

export interface GameRating { value: number; /** False when the PGN had no rating to compare with. */ compared: boolean }

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const turn = (n: Node) => n.fen.split(' ')[1] as Color;

function centipawns(e: PosEval, color: Color): number {
  const l = e.lines[0];
  if (!l) return 0;
  const white = l.mate !== undefined ? Math.sign(l.mate) * 1000 : Math.max(-1000, Math.min(1000, l.cp ?? 0));
  return color === 'w' ? white : -white;
}

/** 1 for games of ten minutes or more, 0 for faster ones, in between when unknown. */
export function rapidShare(timeControl = ''): number {
  if (timeControl.includes('/')) return 1;
  const m = /^(\d+)(?:\+(\d+))?$/.exec(timeControl);
  return m ? Number(Number(m[1]) + 40 * Number(m[2] ?? 0) >= 600) : 0.48;
}

/** Strength shown by the moves alone, or undefined if there are too few to judge. */
export function moveStrength(game: Game, color: Color): number | undefined {
  const mine = game.nodes.filter((n) => n.move?.color === color && n.review);
  const own = mine.filter((n) => n.review!.cls !== 'book' && n.review!.cls !== 'forced');
  if (own.length < MIN_MOVES) return undefined;
  const cpLoss = mean(own.map((n) => {
    const after = n.eval!.over === 'checkmate' ? 1000 : centipawns(n.eval!, color);
    return Math.max(0, centipawns(game.nodes[n.ply - 1].eval!, color) - after);
  }));
  const undecided = own.filter((n) => {
    const before = game.nodes[n.ply - 1];
    const p = ep(before.eval!, turn(before), color);
    return p > 0.1 && p < 0.9;
  });
  const liveLoss = mean((undecided.length ? undecided : own).map((n) => n.review!.loss));
  const best = own.filter((n) => ['best', 'great', 'brilliant'].includes(n.review!.cls)).length / own.length;
  return FIT.base + FIT.cpLoss * Math.log(cpLoss + 5) + FIT.best * best + FIT.liveLoss * Math.log(liveLoss + 0.004)
    + FIT.book * Math.min(8, mine.length - own.length) + FIT.rapid * rapidShare(game.headers.TimeControl);
}

/** The player's own rating, moved up or down by how the game compares with typical games at that level. */
export function gameRating(game: Game, color: Color): GameRating | undefined {
  const strength = moveStrength(game, color);
  if (strength === undefined) return undefined;
  const own = Number(game.headers[color === 'w' ? 'WhiteElo' : 'BlackElo']);
  const compared = own > 0;
  const raw = compared ? own + strength - typical(Math.min(own, 3200)) : strength;
  return { value: Math.round(Math.max(100, Math.min(3500, raw)) / 50) * 50, compared };
}
