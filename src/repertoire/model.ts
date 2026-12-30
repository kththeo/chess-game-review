import { Chess, type Color, type Move } from 'chess.js';
import { play } from '../review/material.ts';

/** One saved answer: the move to play in a position, and when to practise it next. */
export interface Card {
  /** Empty when the answer was removed; kept so the removal reaches other devices too. */
  move: string;
  /** On how many days in a row it was remembered. */
  step: number;
  due: number;
  /** How well it is remembered, see learn.ts: stability in days, difficulty, when it was first and last practised, and on how many days it was missed. All missing while it is new. */
  s?: number;
  d?: number;
  first?: number;
  last?: number;
  lapses?: number;
  /** When it last changed. The newest version wins when two devices disagree. */
  t: number;
  /** The user's own reminder of why this is the move. */
  note?: string;
}
export const NOTE_LENGTH = 500;
export type Cards = Record<string, Card>;
/** A repertoire of its own next to the main ones, such as one gambit. */
export interface Named {
  id: string;
  name: string;
  color: Color;
  /** The moves it starts after, or none if it covers everything. Your own moves among them are saved too. */
  start: string[];
  /** What the opening is about, in the user's words. */
  about: string;
  cards: Cards;
  /** When its name, description or existence last changed. */
  t: number;
  /** Deleted; kept so the removal reaches other devices too. */
  gone?: true;
}
export const NAME_LENGTH = 60;
export const ABOUT_LENGTH = 1000;
/** The main answers for each colour, by position, and the repertoires with a name. Opponent moves aren't stored: they follow from the positions. */
export type Repertoire = Record<Color, Cards> & { named: Record<string, Named> };
export const empty = (): Repertoire => ({ w: {}, b: {}, named: {} });
/** The named repertoires of one colour, oldest first. */
export const namedOf = (rep: Repertoire, color: Color) => Object.values(rep.named).filter((n) => !n.gone && n.color === color);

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

/** A position on your turn, and the share of games that get there if you follow your saved moves. */
export interface Gap extends Spot { chance: number }

/** Visits every position on your turn that `keep` lets through, following your saved moves. Move orders that meet are visited once, their chances added up. */
function walk(cards: Cards, color: Color, stats: Stats, from: string[], keep: (chance: number, fen: string) => boolean, visit: (spot: Gap, saved: Move | undefined) => void) {
  const seen = new Set<string>();
  const start = new Chess();
  for (const uci of from) if (!play(start, uci)) return;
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
      if (keep(chance, r.fen)) arrive(to, { fen: r.fen, line: [...spot.line, r.uci], chance });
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
      visit(spot, m);
      if (m) theirs(next, { fen: m.after, line: [...spot.line, m.lan], chance: spot.chance });
    }
    layer = next;
  }
}

/** The positions to answer next, most common first. Those rarer than `minChance` are left out. */
export function gaps(cards: Cards, color: Color, stats: Stats, minChance: number, from: string[] = []): Gap[] {
  const out: Gap[] = [];
  // Rare ways into a position still count towards it, so they are only dropped when they are far too rare to matter.
  walk(cards, color, stats, from, (chance) => chance >= minChance / 20, (spot, saved) => { if (!saved && spot.chance >= minChance && replies(spot.fen).length) out.push(spot); });
  return out.sort((a, b) => b.chance - a.chance);
}

/** The share of games that reach each position with a saved answer, by position. */
export function reachOf(cards: Cards, color: Color, stats: Stats, from: string[] = []): Map<string, number> {
  const out = new Map<string, number>();
  walk(cards, color, stats, from, (chance, fen) => chance > 0 && !!answer(cards, fen), (spot, saved) => { if (saved) out.set(keyOf(spot.fen), spot.chance); });
  return out;
}

/** How many of your moves from here on you know in an average game, before the opponent plays something you have no answer to. */
export const movesKnown = (cards: Cards, color: Color, stats: Stats, from: string[] = []): number =>
  [...reachOf(cards, color, stats, from).values()].reduce((sum, chance) => sum + chance, 0);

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

/** Compares a game with the repertoire that fits it best: the one it followed the longest. Undefined if it never left that one. */
export function bestDeparture(rep: Repertoire, color: Color, moves: Move[]): (Departure & { named?: Named }) | undefined {
  let best: (Departure & { named?: Named }) | undefined;
  const first = moves.find((m) => m.color === color);
  for (const named of [undefined, ...namedOf(rep, color)]) {
    const cards = named?.cards ?? rep[color];
    if (!first || !answer(cards, first.before)) continue;
    const d = departure(cards, color, moves);
    if (!d) return undefined;
    // At the same move, a saved answer says more than a missing one.
    if (!best || d.ply > best.ply || (d.ply === best.ply && d.kind === 'forgot' && best.kind !== 'forgot')) best = named ? { ...d, named } : d;
  }
  return best;
}

/** How often each move was played in each position, from one colour's games. */
export type Habits = Map<string, Map<string, number>>;
export function habits(games: Move[][], plies = 16): Habits {
  const out: Habits = new Map();
  for (const moves of games) {
    for (const m of moves.slice(0, plies)) {
      const at = out.get(keyOf(m.before)) ?? new Map<string, number>();
      out.set(keyOf(m.before), at.set(m.lan, (at.get(m.lan) ?? 0) + 1));
    }
  }
  return out;
}

/** The next move you usually play in a position you can reach but have no answer to. `skip` holds the positions already looked at. */
export function nextHabit(cards: Cards, color: Color, seen: Habits, skip: Set<string>, minTimes = 3): Move | undefined {
  const visited = new Set<string>();
  const queue = [START];
  for (let at = queue.shift(); at; at = queue.shift()) {
    const key = keyOf(at);
    if (visited.has(key)) continue;
    visited.add(key);
    const played = [...(seen.get(key) ?? [])].sort((a, b) => b[1] - a[1]);
    if (turnOf(at) !== color) { queue.push(...played.flatMap(([uci]) => play(new Chess(at!), uci)?.after ?? [])); continue; }
    const saved = answer(cards, at);
    if (saved) { const m = play(new Chess(at), saved.move); if (m) queue.push(m.after); }
    else if (!skip.has(key) && played[0]?.[1] >= minTimes) return play(new Chess(at), played[0][0]);
  }
  return undefined;
}

// ---------- combining devices ----------
const newest = (a: Cards, b: Cards): Cards => {
  const out = { ...a };
  for (const [k, card] of Object.entries(b)) if (!(out[k]?.t >= card.t)) out[k] = card;
  return out;
};

/** Joins two copies of the repertoires; for each position the most recent change wins. */
export function merge(a: Repertoire, b: Repertoire): Repertoire {
  const named = { ...a.named };
  for (const [id, theirs] of Object.entries(b.named)) {
    const ours = named[id];
    if (!ours) { named[id] = theirs; continue; }
    const last = ours.t >= theirs.t ? ours : theirs;
    named[id] = { ...last, cards: last.gone ? {} : newest(ours.cards, theirs.cards) };
  }
  return { w: newest(a.w, b.w), b: newest(a.b, b.b), named };
}

const PROGRESS = ['s', 'd', 'first', 'last', 'lapses'] as const;
const MOVE = /^([a-h][1-8]){2}[qrbn]?$/;
function cleanCards(data: unknown): Cards {
  const out: Cards = {};
  for (const [k, v] of Object.entries((data ?? {}) as Cards)) {
    if (v && (v.move === '' || MOVE.test(v.move)) && [v.step, v.due, v.t].every(Number.isFinite)) out[k] = {
      move: v.move, step: v.step, due: v.due, t: v.t,
      ...Object.fromEntries(PROGRESS.filter((p) => Number.isFinite(v[p]) && v[p]! > 0).map((p) => [p, v[p]])),
      ...(typeof v.note === 'string' && v.note ? { note: v.note.slice(0, NOTE_LENGTH) } : {}),
    };
  }
  return out;
}

/** Accepts only well-formed data, since it may come from another device or an older version. */
export function clean(data: unknown): Repertoire {
  const from = data as Partial<Repertoire> | null;
  const out: Repertoire = { w: cleanCards(from?.w), b: cleanCards(from?.b), named: {} };
  for (const [id, n] of Object.entries((from?.named ?? {}) as Record<string, Partial<Named> | null>)) {
    if (!n || !/^[a-z]\w{0,40}$/.test(id) || typeof n.name !== 'string' || !(n.color === 'w' || n.color === 'b') || !Number.isFinite(n.t)) continue;
    const start: string[] = [];
    const c = new Chess();
    for (const uci of Array.isArray(n.start) ? n.start : []) { if (!play(c, String(uci))) break; start.push(String(uci)); }
    out.named[id] = { id, name: n.name.slice(0, NAME_LENGTH), color: n.color, start, about: String(n.about ?? '').slice(0, ABOUT_LENGTH), cards: n.gone ? {} : cleanCards(n.cards), t: n.t!, ...(n.gone ? { gone: true } : {}) };
  }
  return out;
}
