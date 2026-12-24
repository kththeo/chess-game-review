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
export interface Spot { fen: string; /** Moves from the start. */ line: string[]; /** Share of games that get here if you follow your repertoire. */ chance: number }
export interface Walk { prepared: (Spot & { card: Card })[]; /** Common positions without an answer, most common first. */ gaps: Spot[]; /** Share of games that never reach one of the gaps. */ coverage: number }

/** Follows the saved answers against everything the opponent may play. Gaps rarer than `minChance` are ignored. */
export function walk(cards: Cards, color: Color, stats: Stats, minChance: number): Walk {
  const prepared: Walk['prepared'] = [];
  const gaps: Spot[] = [];
  const seen = new Set<string>();
  let mine = new Map<string, Spot>();
  const arrive = (to: Map<string, Spot>, spot: Spot) => {
    const k = keyOf(spot.fen);
    const other = to.get(k);
    // Another move order may lead here too: keep the more common one and add up the chances.
    if (!other) to.set(k, spot);
    else to.set(k, { ...(spot.chance > other.chance ? spot : other), chance: spot.chance + other.chance });
  };
  const replies = (from: Spot): Map<string, Spot> => {
    const to = new Map<string, Spot>();
    const shares = new Map(movesPlayed(stats, from.fen).moves.map((m) => [m.uci, m.share]));
    for (const m of new Chess(from.fen).moves({ verbose: true })) {
      const chance = from.chance * (shares.get(m.lan) ?? 0);
      if (chance >= minChance || answer(cards, m.after)) to.set(keyOf(m.after), { fen: m.after, line: [...from.line, m.lan], chance });
    }
    return to;
  };
  const first: Spot = { fen: START, line: [], chance: 1 };
  if (color === 'w') mine.set(keyOf(START), first);
  else mine = replies(first);
  while (mine.size) {
    const next = new Map<string, Spot>();
    for (const [k, spot] of mine) {
      if (seen.has(k)) continue;
      seen.add(k);
      const card = answer(cards, spot.fen);
      const m = card && play(new Chess(spot.fen), card.move);
      if (!m) {
        if (spot.chance >= minChance && new Chess(spot.fen).moves().length) gaps.push(spot);
        continue;
      }
      prepared.push({ ...spot, card: card! });
      for (const reply of replies({ fen: m.after, line: [...spot.line, m.lan], chance: spot.chance }).values()) arrive(next, reply);
    }
    mine = next;
  }
  gaps.sort((a, b) => b.chance - a.chance);
  return { prepared, gaps, coverage: !prepared.length ? 0 : Math.max(0, 1 - gaps.reduce((n, g) => n + g.chance, 0)) };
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

export function practised(card: Card, remembered: boolean, now = Date.now()): Card {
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
