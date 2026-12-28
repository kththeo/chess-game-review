import { Chess } from 'chess.js';
import { describe, expect, test } from 'vitest';
import { answer, botMove, clean, departure, dueStretches, gaps, habits, INTERVALS, keyOf, merge, movesKnown, movesPlayed, nextHabit, nextReply, practised, removeAnswer, saveLine, START, tree, type Cards, type Repertoire } from '../src/repertoire/model';
import { importPgn, toPgn } from '../src/repertoire/pgn';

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

describe('how much you know', () => {
  test('adds up the chance of reaching each saved answer', () => {
    expect(movesKnown({}, 'w', stats)).toBe(0);
    expect(movesKnown(cardsFrom('w', 'e4'), 'w', stats)).toBe(1);
    // 1 for e4, half the games for 1…e5, and 75% of those for 2…Nc6.
    expect(movesKnown(cardsFrom('w', 'e4 e5 Nf3 Nc6 Bb5'), 'w', stats)).toBeCloseTo(1 + 0.5 + 0.375);
    expect(movesKnown(cardsFrom('w', 'e4 e5 Nf3 Nc6 Bb5'), 'w', stats, ['e2e4', 'e7e5'])).toBeCloseTo(1.75);
    expect(movesKnown(cardsFrom('b', 'e4 c5'), 'b', stats)).toBeCloseTo(0.6);
  });
});

describe('reviewing', () => {
  const later = (cards: Cards, pgn: string) => { cards[keyOf(after(pgn))].due = 9000; };
  test('goes from the first due move of a line to its last', () => {
    const cards = cardsFrom('w', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4');
    later(cards, ''); later(cards, 'e4 e5 Nf3 Nc6 Bb5 a6');
    expect(dueStretches(cards, 'w', tree(cards, 'w').lines, 5000)).toMatchObject([{ from: 2, to: 5 }]);
  });
  test('asks each due move once, and nothing when none are due', () => {
    const cards = cardsFrom('w', 'e4 e5 Nf3 Nc6 Bb5', 'e4 c5 Nf3');
    const { lines } = tree(cards, 'w');
    expect(dueStretches(cards, 'w', lines, 5000).map((s) => [s.from, s.to])).toEqual([[0, 5], [2, 3]]);
    expect(dueStretches(cards, 'w', lines, 500)).toEqual([]);
  });
});

describe('what you usually play', () => {
  const games = [...Array(3).fill('e4 e5 Bc4 Nc6 Qh5'), ...Array(2).fill('e4 e5 Nf3'), 'd4 d5'].map(moves);
  test('is found position by position, along saved moves', () => {
    const seen = habits(games);
    const cards: Cards = {};
    const skip = new Set<string>();
    const found: string[] = [];
    for (let m = nextHabit(cards, 'w', seen, skip); m; m = nextHabit(cards, 'w', seen, skip)) { found.push(m.san); saveLine(cards, 'w', [m]); }
    expect(found).toEqual(['e4', 'Bc4', 'Qh5']);
  });
  test('saved moves win, and a move left out ends that line', () => {
    const seen = habits(games);
    expect(nextHabit(cardsFrom('w', 'e4 e5 Nf3'), 'w', seen, new Set())).toBeUndefined();
    expect(nextHabit(cardsFrom('w', 'e4'), 'w', seen, new Set([keyOf(after('e4 e5'))]))).toBeUndefined();
  });
});

describe('PGN', () => {
  const lines = (cards: Cards, c: 'w' | 'b') => tree(cards, c).lines.map((l) => l.join(' ')).sort();
  test('a repertoire survives being saved and loaded, notes included', () => {
    for (const [c, ...l] of [['w', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4', 'e4 e5 Nf3 d6 d4', 'e4 c5 Nf3 d6 d4', 'e4 e6 d4 d5 Nc3'], ['b', 'e4 c5 Nf3 d6', 'e4 c5 d4 cxd4', 'd4 Nf6 c4 e6 Nc3 Bb4']] as const) {
      const cards = cardsFrom(c, ...l);
      const noted = keyOf(after(c === 'w' ? 'e4 e5' : 'e4'));
      cards[noted].note = 'Fights for {d4}\nand develops';
      const copy: Cards = {};
      const result = importPgn(copy, c, toPgn(cards, c));
      expect(result).toMatchObject({ kept: [], unreadable: 0, added: Object.keys(cards).length });
      expect(lines(copy, c)).toEqual(lines(cards, c));
      expect(copy[noted].note).toBe('Fights for d4 and develops');
    }
  });
  test('writes move numbers and variations the usual way', () => {
    expect(toPgn(cardsFrom('w', 'e4 e5 Nf3', 'e4 c5 Nc3'), 'w')).toMatch(/\n1\. e4 e5 \(1\.\.\. c5 2\. Nc3\) 2\. Nf3 \*\n$|\n1\. e4 c5 \(1\.\.\. e5 2\. Nf3\) 2\. Nc3 \*\n$/);
  });
  test('reads symbols, comments, nested variations and several games', () => {
    const cards: Cards = {};
    const r = importPgn(cards, 'w', '[Event "a"]\n\n1.e4! {[%csl Ge4] best (by test)} e5 $1 (1...c5 2.Nf3 (2.c3 d5 3.exd5) 2...d6 3.d4) 2.Nf3 Nf6 3.Bc4 Nxe4 4.0-0 1-0\n\n[Event "b"]\n\n1.e4 e6 2.d4 *');
    expect(r).toMatchObject({ added: 7, unreadable: 0 });
    expect(answer(cards, START)?.note).toBe('best (by test)');
    expect(answer(cards, after('e4 e5 Nf3 Nf6 Bc4 Nxe4'))?.move).toBe('e1g1');
    // 2.c3 is an alternative to a move already chosen, so what follows it stays out too.
    expect(answer(cards, after('e4 c5 c3 d5'))).toBeUndefined();
  });
  test('keeps the answers you already have', () => {
    const cards = cardsFrom('w', 'e4 e5 Nf3');
    const r = importPgn(cards, 'w', '1. e4 e5 2. Nc3 Nf6 3. f4 (3. g3) *\n\n[Event "b"]\n\n1. e4 e5 2. Nc3 Nc6 3. Bc4 *');
    expect(r).toMatchObject({ added: 0, unreadable: 0 });
    expect(r.kept.map((k) => [k.file.san, k.yours])).toEqual([['Nc3', 'Nf3']]);
  });
  test('stops at a move that is not possible, but reads the rest', () => {
    const cards: Cards = {};
    expect(importPgn(cards, 'w', '1. e4 e5 (1... c5 2. Ke4 d6 3. d4) 2. Nf3 *')).toMatchObject({ added: 2, unreadable: 1 });
    expect(importPgn(cards, 'w', 'hello there')).toMatchObject({ added: 0 });
  });
});

describe('PGN files from elsewhere', () => {
  const saved = (pgn: string, c: 'w' | 'b' = 'w') => { const cards: Cards = {}; const r = importPgn(cards, c, pgn); return { r, has: (at: string) => answer(cards, after(at))?.move }; };
  test('a null move ends its line', () => {
    const { r, has } = saved('1. e4 e6 2. d4 d5 (2... -- 3. e5 d5 4. Nf3) 3. Nc3 *');
    expect(r).toMatchObject({ added: 3, unreadable: 0 });
    expect(has('e4 e6 d4 e5')).toBeUndefined();
    expect(has('e4 e6 d4 d5')).toBe('b1c3');
  });
  test('games without a blank line between them, and brackets inside comments', () => {
    const { r, has } = saved('[Event "a"]\n\n1. e4 { see\n\n[Event "x"] } e5 2. Nf3 1-0\n[Event "b"]\n1. e4 c5 2. Nc3 *\n1. e4 e6 2. d4');
    expect(r).toMatchObject({ added: 4, unreadable: 0 });
    expect(has('e4 c5')).toBe('b1c3');
    expect(has('e4 e6')).toBe('d2d4');
  });
  test('en passant marks are skipped, and games from other positions too', () => {
    expect(saved('1. e4 a6 2. e5 d5 3. exd6 e.p. exd6 4. d4 *').r).toMatchObject({ added: 4, unreadable: 0 });
    expect(saved('[FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]\n[SetUp "1"]\n\n1. e4 *').r.added).toBe(0);
  });
  test('the alternative to an impossible move is read, but not alternatives to moves after it', () => {
    expect(saved('1. e4 e5 2. Ke4 (2. Nf3 Nc6 3. Bb5) *').has('e4 e5 Nf3 Nc6')).toBe('f1b5');
    expect(saved('1. e4 e5 2. Ke4 d6 (2... d5 3. exd5) *').r).toMatchObject({ added: 1, unreadable: 1 });
  });
});

test('a position reached by several rare move orders counts with all of them', () => {
  // 1.d4 Nf6 2.c4 e6 and 1.d4 e6 2.c4 Nf6 meet; each way in is a 6% chance.
  const s = { [keyOf(START)]: '100 d2d4:100:50', [keyOf(after('d4'))]: '100 g8f6:10:50 e7e6:10:50', [keyOf(after('d4 Nf6 c4'))]: '10 e7e6:6:50', [keyOf(after('d4 e6 c4'))]: '10 g8f6:6:50' };
  const cards = cardsFrom('w', 'd4 Nf6 c4', 'd4 e6 c4');
  expect(gaps(cards, 'w', s, 0.1).map((g) => Number(g.chance.toFixed(2)))).toEqual([0.12]);
  expect(gaps(cards, 'w', s, 0.13)).toEqual([]);
});

test('notes are kept while the move is, and cut to a sensible length', () => {
  const ok = { move: 'e2e4', step: 0, due: 0, t: 1 };
  expect(clean({ w: { a: { ...ok, note: 'x'.repeat(900) }, b: { ...ok, note: 5 } } }).w).toEqual({ a: { ...ok, note: 'x'.repeat(500) }, b: ok });
  expect(practised({ ...ok, note: 'why' }, true, 5).note).toBe('why');
});
