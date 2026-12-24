import { Chess } from 'chess.js';
import { describe, expect, test } from 'vitest';
import { answer, botMove, clean, departure, gaps, INTERVALS, keyOf, merge, movesPlayed, nextReply, practised, removeAnswer, saveLine, START, tree, type Cards, type Repertoire } from '../src/repertoire/model';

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

describe('the tree of saved lines', () => {
  const uci = (pgn: string) => moves(pgn).map((m) => m.lan);
  test('lists every position with an answer and every line to its end', () => {
    const t = tree(cardsFrom('w', 'e4 e5 Nf3 Nc6 Bb5', 'e4 c5 Nf3'), 'w');
    expect(t.spots).toHaveLength(4);
    expect(t.lines.sort()).toEqual([uci('e4 c5 Nf3'), uci('e4 e5 Nf3 Nc6 Bb5')]);
  });
  test('can start further in', () => {
    const cards = cardsFrom('w', 'e4 e5 Nf3 Nc6 Bb5', 'e4 c5 Nf3');
    expect(tree(cards, 'w', uci('e4 e5')).lines).toEqual([uci('e4 e5 Nf3 Nc6 Bb5')]);
    expect(tree(cards, 'w', uci('e4 e5 Nf3 Nc6 Bb5'))).toEqual({ spots: [], lines: [] });
  });
  test('works for Black, and is empty when nothing is saved', () => {
    expect(tree(cardsFrom('b', 'e4 c5', 'd4 Nf6 c4 e6'), 'b').lines.sort()).toEqual([uci('d4 Nf6 c4 e6'), uci('e4 c5')]);
    expect(tree({}, 'w')).toEqual({ spots: [], lines: [] });
    expect(tree({}, 'b')).toEqual({ spots: [], lines: [] });
  });
  test('another move order reaches the same answer once', () => {
    const cards = cardsFrom('w', 'd4 Nf6 c4 e6 Nc3', 'd4 e6 c4 Nf6');
    expect(answer(cards, after('d4 e6 c4 Nf6'))?.move).toBe('b1c3');
    const t = tree(cards, 'w');
    expect(t.spots.filter((p) => answer(cards, p.fen)?.move === 'b1c3')).toHaveLength(1);
    expect(t.lines).toHaveLength(2);
  });
  test('repeating positions do not loop forever', () => {
    const cards = cardsFrom('w', 'Nf3 Nf6');
    cards[keyOf(after('Nf3 Nf6'))] = { move: 'f3g1', step: 0, due: 0, t: 1 };
    cards[keyOf(after('Nf3 Nf6 Ng1 Ng8'))] = { move: 'g1f3', step: 0, due: 0, t: 1 };
    expect(tree(cards, 'w').spots).toHaveLength(2);
  });
});

describe('building', () => {
  const uci = (pgn: string) => moves(pgn).map((m) => m.lan);
  test('starts with the first move, or as Black with the answers to it', () => {
    expect(gaps({}, 'w', stats, 0.02).map((g) => g.line)).toEqual([[]]);
    expect(gaps({}, 'b', stats, 0.02).map((g) => g.line)).toEqual([['e2e4'], ['d2d4']]);
  });
  test('goes on with the most common position without an answer', () => {
    const g = gaps(cardsFrom('w', 'e4 e5 Nf3'), 'w', stats, 0.02);
    expect(g.map((x) => [x.line.at(-1), Number(x.chance.toFixed(3))])).toEqual([['b8c6', 0.375], ['c7c5', 0.3], ['d7d6', 0.125]]);
    expect(gaps(cardsFrom('w', 'e4 e5 Nf3'), 'w', stats, 0.2)).toHaveLength(2);
  });
  test('can stay within one opening', () => {
    expect(gaps(cardsFrom('w', 'e4 e5 Nf3'), 'w', stats, 0.02, uci('e4 e5')).map((g) => g.line.at(-1))).toEqual(['b8c6', 'd7d6']);
  });
  test('the program plays the most common move that needs an answer', () => {
    expect(nextReply({}, stats, after('e4'))).toBe('e7e5');
    expect(nextReply(cardsFrom('w', 'e4 e5 Nf3'), stats, after('e4'))).toBe('c7c5');
    expect(nextReply(cardsFrom('w', 'e4 e5 Nf3', 'e4 c5 Nf3'), stats, after('e4'))).toBeUndefined();
  });
});

describe('the practice bot', () => {
  const cards = cardsFrom('w', 'e4 e5 Nf3', 'e4 a6 d4');
  const picks = (anything: boolean, avoid = new Set<string>()) => new Set([...Array(100).keys()].map((i) => botMove(cards, stats, after('e4'), avoid, anything, () => i / 100)));
  test('plays only saved lines, rare ones too', () => expect(picks(false)).toEqual(new Set(['e7e5', 'a7a6'])));
  test('can add common moves without an answer, but no rare ones', () => expect(picks(true)).toEqual(new Set(['e7e5', 'a7a6', 'c7c5'])));
  test('stops at the end of a line and does not repeat positions', () => {
    expect(botMove(cards, stats, after('e4 e5 Nf3'), new Set(), false)).toBeUndefined();
    expect(picks(false, new Set([keyOf(after('e4 e5'))]))).toEqual(new Set(['a7a6']));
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
  for (let i = 0; i < 9; i++) card = practised(card, true, card.due);
  expect(card.step).toBe(INTERVALS.length);
  expect(practised(card, true, card.due - 1)).toBe(card);
  expect(practised(card, true, card.due).due - card.due).toBe(INTERVALS.at(-1)! * 86_400_000);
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
