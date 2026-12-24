import { Chess } from 'chess.js';
import { describe, expect, test } from 'vitest';
import { answer, clean, departure, INTERVALS, keyOf, merge, movesPlayed, practised, removeAnswer, saveLine, START, walk, type Cards, type Repertoire } from '../src/repertoire/model';

const moves = (pgn: string) => { const c = new Chess(); for (const san of pgn.split(' ').filter(Boolean)) c.move(san); return c.history({ verbose: true }); };
const after = (pgn: string) => moves(pgn).at(-1)?.after ?? START;
const cardsFrom = (color: 'w' | 'b', ...lines: string[]) => { const cards: Cards = {}; for (const l of lines) saveLine(cards, color, moves(l), 1000); return cards; };
const stats = {
  [keyOf(START)]: '1000 e2e4:600:52 d2d4:400:51',
  [keyOf(after('e4'))]: '1000 e7e5:500:50 c7c5:300:48 e7e6:10:50',
  [keyOf(after('e4 e5 Nf3'))]: '200 b8c6:150:50 d7d6:50:55',
};

test('reads how often moves are played', () => {
  const { games, moves: m } = movesPlayed(stats, after('e4'));
  expect(games).toBe(1000);
  expect(m[1]).toEqual({ uci: 'c7c5', games: 300, share: 0.3, white: 0.48 });
  expect(movesPlayed(stats, after('a4'))).toEqual({ games: 0, moves: [] });
});

describe('gaps', () => {
  test('an empty repertoire has one gap: the first move', () => {
    const w = walk({}, 'w', stats, 0.02);
    expect(w.gaps.map((g) => g.line)).toEqual([[]]);
    expect(w.coverage).toBe(0);
    expect(walk({}, 'b', stats, 0.02).gaps.map((g) => g.line)).toEqual([['e2e4'], ['d2d4']]);
  });
  test('are ranked by how often they happen, and rare ones are ignored', () => {
    const w = walk(cardsFrom('w', 'e4 e5 Nf3'), 'w', stats, 0.02);
    expect(w.prepared.map((p) => p.line)).toEqual([[], ['e2e4', 'e7e5']]);
    expect(w.gaps.map((g) => [g.line.at(-1), Number(g.chance.toFixed(3))])).toEqual([['b8c6', 0.375], ['c7c5', 0.3], ['d7d6', 0.125]]);
    expect(w.coverage).toBeCloseTo(0.2);
  });
  test('saved answers to rare moves still count as prepared', () => {
    expect(walk(cardsFrom('w', 'e4 a6 d4'), 'w', stats, 0.02).prepared).toHaveLength(2);
  });
  test('another move order reaches the same answer', () => {
    const cards = cardsFrom('w', 'd4 Nf6 c4 e6 Nc3', 'd4 e6 c4 Nf6');
    const w = walk(cards, 'w', {}, 0.02);
    expect(answer(cards, after('d4 e6 c4 Nf6'))?.move).toBe('b1c3');
    expect(w.prepared.filter((p) => p.card.move === 'b1c3')).toHaveLength(1);
  });
  test('repeating positions do not loop forever', () => {
    const cards = cardsFrom('w', 'Nf3 Nf6');
    cards[keyOf(after('Nf3 Nf6'))] = { move: 'f3g1', step: 0, due: 0, t: 1 };
    expect(walk(cards, 'w', {}, 0.02).prepared).toHaveLength(2);
  });
});

test('saving a line keeps progress on moves that were already known', () => {
  const cards = cardsFrom('w', 'e4 e5 Nf3');
  cards[keyOf(START)] = practised(cards[keyOf(START)], true, 5000);
  expect(saveLine(cards, 'w', moves('e4 e5 Nc3'), 9000)).toBe(1);
  expect(answer(cards, START)?.step).toBe(1);
  expect(answer(cards, after('e4 e5'))?.move).toBe('b1c3');
});

test('practice intervals grow, and a miss starts over', () => {
  let card = practised({ move: 'e2e4', step: 0, due: 0, t: 0 }, true, 0);
  expect(card.due).toBe(86_400_000);
  for (let i = 0; i < 9; i++) card = practised(card, true, 0);
  expect(card.due).toBe(INTERVALS.at(-1)! * 86_400_000);
  expect(practised(card, false, 7)).toMatchObject({ step: 0, due: 7 });
});

test('finds where a game left the repertoire', () => {
  const cards = cardsFrom('w', 'e4 e5 Nf3 Nc6 Bb5');
  expect(departure(cards, 'w', moves('e4 e5 Nf3 Nc6 Bc4 Bc5'))).toEqual({ kind: 'forgot', ply: 4, played: 'Bc4', saved: 'Bb5' });
  expect(departure(cards, 'w', moves('e4 c5 Nf3'))).toEqual({ kind: 'unprepared', ply: 2 });
  expect(departure(cards, 'w', moves('e4 e5'))).toBeUndefined();
  expect(departure(cards, 'b', moves('e4 e5'))).toBeUndefined();
});

test('two devices: the newest change wins, including removals', () => {
  const a: Repertoire = { w: cardsFrom('w', 'e4 e5 Nf3'), b: {} };
  const b: Repertoire = { w: { ...a.w }, b: cardsFrom('b', 'e4 c5') };
  removeAnswer(b.w, after('e4 e5'), 2000);
  for (const m of [merge(a, b), merge(b, a)]) {
    expect(answer(m.w, after('e4 e5'))).toBeUndefined();
    expect(answer(m.w, START)?.move).toBe('e2e4');
    expect(answer(m.b, after('e4'))?.move).toBe('c7c5');
  }
});

test('ignores damaged data', () => {
  expect(clean(null)).toEqual({ w: {}, b: {} });
  const ok = { move: 'e2e4', step: 0, due: 0, t: 1 };
  expect(clean({ w: { a: ok, b: { ...ok, move: '<img>' }, c: null, d: { move: 'e2e4' } }, x: 1 })).toEqual({ w: { a: ok }, b: {} });
});
