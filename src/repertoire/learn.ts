import { Chess, type Color } from 'chess.js';
import { play } from '../review/material.ts';
import { answer, keyOf, namedOf, reachOf, tree, type Card, type Cards, type Repertoire, type Spot, type Stats } from './model.ts';

// When to practise a move, and which moves to learn next. README.md, "How learning works", has the reasons.

const DAY = 86_400_000;
/** A new day starts at 4 in the morning, so an evening that runs late still counts as one. */
export function dayStart(t: number, plus = 0): number {
  const d = new Date(t);
  if (d.getHours() < 4) d.setDate(d.getDate() - 1);
  d.setHours(4, 0, 0, 0);
  d.setDate(d.getDate() + plus);
  return d.getTime();
}
const daysBetween = (a: number, b: number) => Math.max(0, Math.round((dayStart(b) - dayStart(a)) / DAY));

// ---------- how well a move is remembered ----------
/** FSRS-6 with its published default weights: github.com/open-spaced-repetition/awesome-fsrs/wiki/The-Algorithm */
const W = [0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542];
const FACTOR = 0.9 ** (-1 / W[20]) - 1;
/** Only two of its four grades are used, since the board knows if a move was right but not how hard it felt. */
const MISSED = 1, RIGHT = 3;
const between = (low: number, x: number, high: number) => Math.min(high, Math.max(low, x));
const firstDifficulty = (grade: number) => between(1, W[4] - Math.exp(W[5] * (grade - 1)) + 1, 10);
/** However well a move is known, it comes back about twice a year. */
export const LONGEST = 180;
/** The fixed intervals used before, to carry over progress made with them. */
const OLD_INTERVALS = [1, 3, 7, 16, 35, 90];

interface Memory { /** Days until the chance of remembering it has dropped to 90%. */ s: number; /** 1 (easy) to 10. */ d: number; last: number }
function memory(card: Card): Memory | undefined {
  if (card.s && card.d && card.last) return { s: card.s, d: card.d, last: card.last };
  if (!card.step) return undefined;
  const s = OLD_INTERVALS[Math.min(card.step, OLD_INTERVALS.length) - 1];
  return { s, d: firstDifficulty(RIGHT), last: card.due - s * DAY };
}

/** Saved, but never practised. */
export const isNew = (card: Card) => !memory(card);
/** Practised before, and about to be forgotten. */
export const isDue = (card: Card, now = Date.now()) => !isNew(card) && card.due <= now;

/** The card after practising it once. Right again on the same day proves little, so that only counts after a miss. */
export function practised(card: Card, remembered: boolean, now = Date.now()): Card {
  const m = memory(card);
  const grade = remembered ? RIGHT : MISSED;
  const done = (s: number, d: number): Card => {
    s = between(0.1, s, 10_000);
    return {
      ...card, s: Number(s.toFixed(3)), d: Number(d.toFixed(3)), first: card.first ?? now, last: now, t: now,
      step: remembered ? card.step + 1 : 0,
      due: remembered ? dayStart(now, between(1, Math.round(s), LONGEST)) : now,
      ...(!remembered && m ? { lapses: (card.lapses ?? 0) + 1 } : {}),
    };
  };
  if (!m) return done(W[grade - 1], firstDifficulty(grade));
  const { s, d } = m;
  const days = daysBetween(m.last, now);
  if (!days) {
    // Missed twice in one sitting is still one miss.
    if (remembered ? card.due > now : !card.step) return card;
    const change = Math.exp(W[17] * (grade - 3 + W[18])) * s ** -W[19];
    return done(s * (remembered ? Math.max(1, change) : change), d);
  }
  const chance = (1 + (FACTOR * days) / s) ** -W[20];
  const moved = d - W[6] * (grade - 3) * ((10 - d) / 9);
  const harder = between(1, W[7] * firstDifficulty(4) + (1 - W[7]) * moved, 10);
  return done(remembered
    ? s * (1 + Math.exp(W[8]) * (11 - d) * s ** -W[9] * (Math.exp(W[10] * (1 - chance)) - 1))
    : Math.min(s, W[11] * d ** -W[12] * ((s + 1) ** W[13] - 1) * Math.exp(W[14] * (1 - chance))), harder);
}

export type Level = 'new' | 'learning' | 'known';
/** A move is known once it is likely to be remembered for three weeks. */
export function levelOf(card: Card): Level {
  const m = memory(card);
  return !m ? 'new' : card.step && m.s >= 21 ? 'known' : 'learning';
}
/** Missed on this many days, a move needs more than repetition. */
export const STUBBORN = 3;

// ---------- all repertoires together ----------
export interface Book { color: Color; /** Of the named repertoire, or empty for the main one. */ id: string; cards: Cards; start: string[] }
export const booksOf = (rep: Repertoire): Book[] => (['w', 'b'] as const).flatMap((color) => [
  { color, id: '', cards: rep[color], start: [] }, ...namedOf(rep, color).map((n) => ({ color, id: n.id, cards: n.cards, start: n.start })),
]);

/** Stores what practising a move did, also in the other repertoires that play the same move there. */
export function credit(rep: Repertoire, color: Color, key: string, card: Card) {
  const { s, d, step, due, first, last, lapses, t } = card;
  for (const { cards } of booksOf(rep).filter((b) => b.color === color)) {
    if (cards[key]?.move === card.move) cards[key] = { ...cards[key], s, d, step, due, first, last, t, ...(lapses ? { lapses } : {}) };
  }
}

/** How many different moves were practised for the first time today. */
export function learnedToday(rep: Repertoire, now = Date.now()): number {
  const keys = new Set<string>();
  for (const { color, cards } of booksOf(rep)) for (const [k, c] of Object.entries(cards)) if (c.move && (c.first ?? 0) >= dayStart(now)) keys.add(color + k);
  return keys.size;
}

// ---------- what to practise ----------
/** Part of a saved line to go through: from the position before move `from` up to move `to`. */
export interface Stretch { line: string[]; from: number; to: number }

/** Covers every move that is due with as few lines as is easy to find, each from its first due move to its last. Moves before `start` don't count. */
export function dueStretches(cards: Cards, color: Color, lines: string[][], now = Date.now(), start = 0): Stretch[] {
  const withDue = lines.map((line) => {
    const c = new Chess();
    const due: { ply: number; key: string }[] = [];
    line.forEach((uci, ply) => {
      const card = ply >= start && c.turn() === color ? answer(cards, c.fen()) : undefined;
      if (card && isDue(card, now)) due.push({ ply, key: keyOf(c.fen()) });
      play(c, uci);
    });
    return { line, due };
  }).filter((l) => l.due.length).sort((a, b) => b.due.length - a.due.length);
  const covered = new Set<string>();
  const out: Stretch[] = [];
  for (const { line, due } of withDue) {
    const left = due.filter((d) => !covered.has(d.key));
    if (!left.length) continue;
    left.forEach((d) => covered.add(d.key));
    out.push({ line, from: left[0].ply, to: left.at(-1)!.ply + 1 });
  }
  return out;
}

/** The new moves to learn, a few at a time along one line: those met most often first, and never one whose earlier moves are still new. */
export function lessons(cards: Cards, color: Color, stats: Stats, from: string[], total: number, size = 5): Stretch[] {
  const { spots } = tree(cards, color, from);
  const reach = reachOf(cards, color, stats, from);
  const at = (line: string[]) => line.join(' ');
  const byLine = new Map(spots.map((s) => [at(s.line), s]));
  const fresh = new Set(spots.filter((s) => isNew(answer(cards, s.fen)!)));
  const chance = (s: Spot) => reach.get(keyOf(s.fen)) ?? 0;
  const likeliest = (list: Spot[]) => list.reduce<Spot | undefined>((best, s) => (best && chance(best) >= chance(s) ? best : s), undefined);
  const next = new Map<string, Spot[]>();
  for (const s of spots) { const k = at(s.line.slice(0, -2)); if (s.line.length >= from.length + 2) next.set(k, [...(next.get(k) ?? []), s]); }
  const ready = (s: Spot) => { const before = s.line.length >= from.length + 2 ? byLine.get(at(s.line.slice(0, -2))) : undefined; return !before || !fresh.has(before); };
  const out: Stretch[] = [];
  while (total > 0) {
    const first = likeliest([...fresh].filter(ready));
    if (!first) break;
    let last = first;
    let count = 0;
    for (let s: Spot | undefined = first; s; s = likeliest((next.get(at(s.line)) ?? []).filter((x) => fresh.has(x)))) {
      last = s;
      fresh.delete(s);
      total--;
      if (++count >= size || total <= 0) break;
    }
    out.push({ line: [...last.line, answer(cards, last.fen)!.move], from: first.line.length, to: last.line.length + 1 });
  }
  return out;
}

/** How many squares differ between two positions. */
function distance(a: string, b: string): number {
  const squares = (fen: string) => fen.split(' ')[0].replace(/\d/g, (n) => ' '.repeat(Number(n)));
  const [x, y] = [squares(a), squares(b)];
  return [...x].filter((p, i) => p !== y[i]).length;
}

/** The position a wrong move was probably mixed up with: one that looks much the same, where it is the saved move. */
export function mixedUp(cards: Cards, spots: Spot[], fen: string, wrong: string): Spot | undefined {
  return spots.filter((s) => { const c = answer(cards, s.fen)!; return c.move === wrong && !isNew(c) && keyOf(s.fen) !== keyOf(fen); })
    .map((spot) => ({ spot, far: distance(spot.fen, fen) })).filter((x) => x.far <= 6).sort((a, b) => a.far - b.far)[0]?.spot;
}

/** Only the moves that have been practised, to see how far they reach in a real game. */
export const learnedOnly = (cards: Cards): Cards => Object.fromEntries(Object.entries(cards).filter(([, c]) => c.move && !isNew(c)));
