import { Chess, type Color, type Move } from 'chess.js';
import { play } from '../review/material';

/** One saved answer: the move to play in a position, and when to practise it next. */
export interface Card {
  /** Empty when the answer was removed; kept so the removal reaches other devices too. */
  move: string;
  /** How many times in a row it was remembered, up to the last interval. */
  step: number;
  due: number;
  /** When it last changed. The newest version wins when two devices disagree. */
  t: number;
}
export type Cards = Record<string, Card>;
/** The answers for each colour, by position. Opponent moves aren't stored: they follow from the positions. */
export type Repertoire = Record<Color, Cards>;

/** A position by what matters for play, so different move orders meet in the same entry. */
export const keyOf = (fen: string) => fen.split(' ').slice(0, 4).join(' ');
const turnOf = (fen: string) => fen.split(' ')[1] as Color;
export const START = new Chess().fen();
export const answer = (cards: Cards, fen: string): Card | undefined => {
  const card = cards[keyOf(fen)];
  return card?.move ? card : undefined;
};

// ---------- how often moves are played ----------
export interface MoveStat { uci: string; games: number; share: number; /** White's score, 0–1. */ white: number }
export type Stats = Record<string, string>;

export function movesPlayed(stats: Stats, fen: string): { games: number; moves: MoveStat[] } {
  const [total, ...rest] = (stats[keyOf(fen)] ?? '0').split(' ');
  const games = Number(total);
  return { games, moves: rest.map((m) => { const [uci, n, white] = m.split(':'); return { uci, games: Number(n), share: Number(n) / games, white: Number(white) / 100 }; }) };
}

// ---------- the repertoire as a tree ----------
export interface Spot { fen: string; /** Moves from the start. */ line: string[] }
export interface Tree { /** Every position you have an answer to. */ spots: Spot[]; /** Every saved line, played out to its last move. */ lines: string[][] }

const replyCache = new Map<string, { uci: string; fen: string }[]>();
function replies(fen: string) {
  let list = replyCache.get(fen);
  if (!list) replyCache.set(fen, (list = new Chess(fen).moves({ verbose: true }).map((m) => ({ uci: m.lan, fen: m.after }))));
  return list;
}
const answered = (cards: Cards, fen: string) => replies(fen).filter((r) => answer(cards, r.fen));

/** Follows the saved answers from a position, against every opponent move that has one. */
export function tree(cards: Cards, color: Color, from: string[] = []): Tree {
  const spots: Spot[] = [];
  const lines: string[][] = [];
  const seen = new Set<string>();
  const mine = (fen: string, line: string[]) => {
    const m = play(new Chess(fen), answer(cards, fen)?.move ?? '');
    if (!m) return;
    const next = [...line, m.lan];
    // Another move order already led here: the rest is listed there.
    if (seen.has(keyOf(fen))) return void lines.push(next);
    seen.add(keyOf(fen));
    spots.push({ fen, line });
    theirs(m.after, next);
  };
  const theirs = (fen: string, line: string[]) => {
    const next = answered(cards, fen);
    if (!next.length) lines.push(line);
    for (const r of next) mine(r.fen, [...line, r.uci]);
  };
  const start = new Chess();
  for (const uci of from) if (!play(start, uci)) return { spots, lines };
  if (start.turn() === color) mine(start.fen(), from);
  else theirs(start.fen(), from);
  return { spots, lines: spots.length ? lines : [] };
}

/** A position still without an answer, and the share of games that get there if you follow your saved moves. */
export interface Gap extends Spot { chance: number }

/** The positions to answer next, most common first. Those rarer than `minChance` are left out. */
export function gaps(cards: Cards, color: Color, stats: Stats, minChance: number, from: string[] = []): Gap[] {
  const out: Gap[] = [];
  const seen = new Set<string>();
  const start = new Chess();
  for (const uci of from) if (!play(start, uci)) return out;
  let layer = new Map<string, Gap>();
  const arrive = (to: Map<string, Gap>, spot: Gap) => {
    // Other move orders may lead here too: keep the more common one and add up the chances.
    const other = to.get(keyOf(spot.fen));
    to.set(keyOf(spot.fen), other ? { ...(spot.chance > other.chance ? spot : other), chance: spot.chance + other.chance } : spot);
  };
  const theirs = (to: Map<string, Gap>, spot: Gap) => {
    const shares = new Map(movesPlayed(stats, spot.fen).moves.map((m) => [m.uci, m.share]));
    for (const r of replies(spot.fen)) {
      const chance = spot.chance * (shares.get(r.uci) ?? 0);
      if (chance >= minChance) arrive(to, { fen: r.fen, line: [...spot.line, r.uci], chance });
    }
  };
  const first: Gap = { fen: start.fen(), line: from, chance: 1 };
  if (start.turn() === color) arrive(layer, first); else theirs(layer, first);
  while (layer.size) {
    const next = new Map<string, Gap>();
    for (const [k, spot] of layer) {
      if (seen.has(k)) continue;
      seen.add(k);
      const m = play(new Chess(spot.fen), answer(cards, spot.fen)?.move ?? '');
      if (m) theirs(next, { fen: m.after, line: [...spot.line, m.lan], chance: spot.chance });
      else if (replies(spot.fen).length) out.push(spot);
    }
    layer = next;
  }
  return out.sort((a, b) => b.chance - a.chance);
}

/** The most common opponent move that still needs an answer. */
export function nextReply(cards: Cards, stats: Stats, fen: string): string | undefined {
  const next = new Map(replies(fen).map((r) => [r.uci, r.fen]));
  return movesPlayed(stats, fen).moves.find((m) => m.share >= 0.03 && next.has(m.uci) && !answer(cards, next.get(m.uci)!))?.uci;
}

/** The practice bot's move, or undefined if it has none. `anything` also allows common moves without a saved answer. */
export function botMove(cards: Cards, stats: Stats, fen: string, avoid: Set<string>, anything: boolean, random = Math.random): string | undefined {
  const fresh = replies(fen).filter((r) => !avoid.has(keyOf(r.fen)));
  const shares = new Map(movesPlayed(stats, fen).moves.map((m) => [m.uci, m.share]));
  const options = fresh.map((r) => {
    const share = shares.get(r.uci) ?? 0;
    if (answer(cards, r.fen)) return [r.uci, anything ? Math.max(share, 0.1) : 1] as const;
    return [r.uci, anything && share >= 0.03 ? share : 0] as const;
  }).filter(([, weight]) => weight);
  let left = random() * options.reduce((n, [, weight]) => n + weight, 0);
  return (options.find(([, weight]) => (left -= weight) < 0) ?? options.at(-1))?.[0];
}

/** Saves your moves of a line. Returns how many answers were new or changed. */
export function saveLine(cards: Cards, color: Color, moves: Move[], now = Date.now()): number {
  let changed = 0;
  for (const m of moves) {
    if (m.color !== color || answer(cards, m.before)?.move === m.lan) continue;
    cards[keyOf(m.before)] = { move: m.lan, step: 0, due: now, t: now };
    changed++;
  }
  return changed;
}

export function removeAnswer(cards: Cards, fen: string, now = Date.now()) {
  cards[keyOf(fen)] = { move: '', step: 0, due: 0, t: now };
}

// ---------- spaced repetition ----------
const DAY = 86_400_000;
/** Days until the next practice after remembering a move once, twice, … in a row. */
export const INTERVALS = [1, 3, 7, 16, 35, 90];

/** Remembering a move before it is due again proves little, so that changes nothing. */
export function practised(card: Card, remembered: boolean, now = Date.now()): Card {
  if (remembered && card.due > now) return card;
  const step = remembered ? Math.min(card.step + 1, INTERVALS.length) : 0;
  return { ...card, step, due: remembered ? now + INTERVALS[step - 1] * DAY : now, t: now };
}

// ---------- your own games ----------
export type Departure =
  | { kind: 'forgot'; ply: number; played: string; saved: string }
  | { kind: 'unprepared'; ply: number };

/** Where a game first left the repertoire. Undefined if it never met a saved answer, or followed the lines to the end. */
export function departure(cards: Cards, color: Color, moves: Move[]): Departure | undefined {
  let met = false;
  for (const [ply, m] of moves.entries()) {
    if (turnOf(m.before) !== color) continue;
    const card = answer(cards, m.before);
    if (!card) return met ? { kind: 'unprepared', ply } : undefined;
    met = true;
    if (card.move !== m.lan) return { kind: 'forgot', ply, played: m.san, saved: play(new Chess(m.before), card.move)?.san ?? card.move };
  }
  return undefined;
}

// ---------- combining devices ----------
/** Joins two copies of a repertoire; for each position the most recent change wins. */
export function merge(a: Repertoire, b: Repertoire): Repertoire {
  const out: Repertoire = { w: { ...a.w }, b: { ...a.b } };
  for (const c of ['w', 'b'] as const) for (const [k, card] of Object.entries(b[c] ?? {})) if (!(out[c][k]?.t >= card.t)) out[c][k] = card;
  return out;
}

/** Accepts only well-formed data, since it may come from another device or an older version. */
export function clean(data: unknown): Repertoire {
  const out: Repertoire = { w: {}, b: {} };
  for (const c of ['w', 'b'] as const) {
    for (const [k, v] of Object.entries(((data as Repertoire | null)?.[c] ?? {}) as Cards)) {
      if (v && /^([a-h][1-8]){2}[qrbn]?$|^$/.test(v.move) && [v.step, v.due, v.t].every(Number.isFinite)) out[c][k] = { move: v.move, step: v.step, due: v.due, t: v.t };
    }
  }
  return out;
}
