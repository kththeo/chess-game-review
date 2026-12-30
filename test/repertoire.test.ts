import { Chess } from 'chess.js';
import { describe, expect, test } from 'vitest';
import { answer, bestDeparture, botMove, clean, departure, gaps, habits, keyOf, merge, movesKnown, movesPlayed, namedOf, nextHabit, nextReply, removeAnswer, saveLine, START, tree, type Cards, type Named, type Repertoire } from '../src/repertoire/model';
import { booksOf, credit, dayStart, dueStretches, isDue, isNew, learnedToday, lessons, levelOf, LONGEST, mixedUp, practised } from '../src/repertoire/learn';
import { importPgn, namedIn, replaceCards, toPgn } from '../src/repertoire/pgn';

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

/** The same moves, as if practised once before. */
const met = (cards: Cards): Cards => Object.fromEntries(Object.entries(cards).map(([k, c]) => [k, { ...c, s: 1, d: 5, first: 1, last: 1 }]));
const noon = (day: number) => new Date(2026, 0, day, 12).getTime();
const fresh = { move: 'e2e4', step: 0, due: 0, t: 0 };
const daysAhead = (card: { due: number }, now: number) => Math.round((card.due - dayStart(now)) / 86_400_000);
/** Remembers a card every time it is due, and gives the days in between. */
const intervals = (card: Parameters<typeof practised>[0], now: number, times: number) => Array.from({ length: times }, () => { card = practised(card, true, now); const days = daysAhead(card, now); now = card.due + 3_600_000 * 8; return days; });

describe('when to practise a move', () => {
  test('intervals grow, faster for a move found without help', () => {
    const known = intervals(fresh, noon(1), 5);
    const taught = intervals(practised(fresh, false, noon(1)), noon(1), 5);
    expect(known[0]).toBe(2);
    expect(taught[0]).toBe(1);
    for (const list of [known, taught]) for (let i = 1; i < 5; i++) expect(list[i]).toBeGreaterThan(list[i - 1]);
    known.forEach((days, i) => expect(days).toBeGreaterThan(taught[i]));
    expect(intervals(fresh, noon(1), 12).at(-1)).toBe(LONGEST);
  });
  test('a miss brings it back today, then tomorrow, and it recovers', () => {
    let card = practised(fresh, true, noon(1));
    card = practised(card, true, noon(3));
    const before = card.s!;
    card = practised(card, false, noon(12));
    expect(card).toMatchObject({ step: 0, due: noon(12), lapses: 1 });
    expect(card.s).toBeLessThan(before);
    expect(practised(card, false, noon(12) + 60_000)).toBe(card);
    expect(daysAhead(practised(card, true, noon(12) + 60_000), noon(12))).toBeLessThanOrEqual(2);
  });
  test('right twice on one day counts once', () => {
    const card = practised(fresh, true, noon(1));
    expect(practised(card, true, noon(1) + 60_000)).toBe(card);
  });
  test('is due the whole day, and a late night belongs to the day before', () => {
    const card = practised(practised(fresh, false, noon(1)), true, new Date(2026, 0, 2, 1).getTime());
    expect(card.due).toBe(new Date(2026, 0, 2, 4).getTime());
    expect(isDue(card, new Date(2026, 0, 2, 7).getTime())).toBe(true);
  });
  test('a saved move is new, not due, and older progress carries over', () => {
    expect([isNew(fresh), isDue(fresh, noon(1)), levelOf(fresh)]).toEqual([true, false, 'new']);
    const old = { ...fresh, step: 3, due: noon(8) };
    expect([isNew(old), isDue(old, noon(7)), isDue(old, noon(9)), levelOf(old)]).toEqual([false, false, true, 'learning']);
    expect(daysAhead(practised(old, true, noon(8)), noon(8))).toBeGreaterThan(7);
    expect(levelOf({ ...old, step: 5 })).toBe('known');
  });
});

describe('what to learn next', () => {
  const s = { ...stats, [keyOf(after('e4 c5 Nf3'))]: '100 d7d6:100:50' };
  const cards = cardsFrom('w', 'e4 e5 Nf3 Nc6 Bb5', 'e4 e5 Nf3 d6 d4', 'e4 c5 Nf3 d6 d4');
  const text = (list: { line: string[]; from: number; to: number }[]) => list.map((l) => [l.line.length, l.from, l.to, l.line.at(-1)]);
  test('the most common line first, then branches once what leads there is taught', () => {
    expect(text(lessons(cards, 'w', s, [], 10, 3))).toEqual([[5, 0, 5, 'f1b5'], [5, 2, 5, 'd2d4'], [5, 4, 5, 'd2d4']]);
  });
  test('stops at the number asked for', () => {
    expect(text(lessons(cards, 'w', s, [], 2))).toEqual([[3, 0, 3, 'g1f3']]);
    expect(lessons(cards, 'w', s, [], 0)).toEqual([]);
  });
  test('leaves out moves already practised, and works without statistics', () => {
    const some = { ...cards, [keyOf(START)]: practised(cards[keyOf(START)], true, noon(1)) };
    expect(lessons(some, 'w', {}, [], 100).flatMap((l) => l.to - l.from).length).toBe(3);
    expect(lessons(some, 'w', s, [], 1)[0].from).toBe(2);
  });
});

test('finds the similar position a wrong move belongs to', () => {
  const cards = cardsFrom('w', 'e4 e5 Nf3 Nc6 Bb5', 'e4 e5 Nf3 d6 d4');
  const { spots } = tree(cards, 'w');
  const at = after('e4 e5 Nf3 d6');
  expect(mixedUp(cards, spots, at, 'f1b5')).toBeUndefined();
  const key = keyOf(after('e4 e5 Nf3 Nc6'));
  cards[key] = practised(cards[key], true, noon(1));
  expect(mixedUp(cards, spots, at, 'f1b5')?.line).toEqual(moves('e4 e5 Nf3 Nc6').map((m) => m.lan));
  expect(mixedUp(cards, spots, at, 'f1c4')).toBeUndefined();
});

test('finds where a game left the repertoire', () => {
  const cards = cardsFrom('w', 'e4 e5 Nf3 Nc6 Bb5');
  expect(departure(cards, 'w', moves('e4 e5 Nf3 Nc6 Bc4 Bc5'))).toEqual({ kind: 'forgot', ply: 4, played: 'Bc4', saved: 'Bb5' });
  expect(departure(cards, 'w', moves('e4 c5 Nf3'))).toEqual({ kind: 'unprepared', ply: 2 });
  expect(departure(cards, 'w', moves('e4 e5'))).toBeUndefined();
  expect(departure(cards, 'b', moves('e4 e5'))).toBeUndefined();
});

test('two devices: the newest change wins, including removals', () => {
  const a: Repertoire = { w: cardsFrom('w', 'e4 e5 Nf3'), b: {}, named: {} };
  const b: Repertoire = { w: { ...a.w }, b: cardsFrom('b', 'e4 c5'), named: {} };
  removeAnswer(b.w, after('e4 e5'), 2000);
  for (const m of [merge(a, b), merge(b, a)]) {
    expect(answer(m.w, after('e4 e5'))).toBeUndefined();
    expect(answer(m.w, START)?.move).toBe('e2e4');
    expect(answer(m.b, after('e4'))?.move).toBe('c7c5');
  }
});

test('ignores damaged data', () => {
  expect(clean(null)).toEqual({ w: {}, b: {}, named: {} });
  const ok = { move: 'e2e4', step: 0, due: 0, t: 1 };
  expect(clean({ w: { a: ok, b: { ...ok, move: '<img>' }, c: null, d: { move: 'e2e4' } }, x: 1 })).toEqual({ w: { a: ok }, b: {}, named: {} });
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
    expect(dueStretches(met(cards), 'w', tree(cards, 'w').lines, 5000)).toMatchObject([{ from: 2, to: 5 }]);
  });
  test('asks each due move once, and nothing when none are due', () => {
    const cards = met(cardsFrom('w', 'e4 e5 Nf3 Nc6 Bb5', 'e4 c5 Nf3'));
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

test('progress survives storage, and nonsense in it does not', () => {
  const card = practised({ move: 'e2e4', step: 0, due: 0, t: 1 }, false, 5000);
  expect(clean({ w: { a: card } }).w).toEqual({ a: card });
  expect(clean({ w: { a: { ...card, s: 'x', d: -1 } } }).w.a).toEqual({ move: 'e2e4', step: 0, due: 5000, t: 5000, first: 5000, last: 5000 });
});

describe('repertoires with a name', () => {
  const named = (id: string, color: 'w' | 'b', start: string, ...lines: string[]): Named => ({ id, name: id, color, start: moves(start).map((m) => m.lan), about: '', cards: cardsFrom(color, start, ...lines), t: 1 });
  const rep = (...list: Named[]): Repertoire => ({ w: cardsFrom('w', 'd4 d5 c4'), b: {}, named: Object.fromEntries(list.map((n) => [n.id, n])) });
  const king = named('king', 'w', 'e4 e5 f4', 'e4 e5 f4 exf4 Nf3');
  const morra = named('morra', 'w', 'e4 c5 d4', 'e4 c5 d4 cxd4 c3');

  test('practising a move counts wherever the same move is saved', () => {
    const r = rep(king, morra);
    r.w = cardsFrom('w', 'd4 d5');
    const key = keyOf(START);
    expect(booksOf(r).map((b) => b.color + b.id)).toEqual(['w', 'wking', 'wmorra', 'b']);
    credit(r, 'w', key, practised(king.cards[key], true, noon(1)));
    expect([r.named.king.cards[key], r.named.morra.cards[key], r.w[key]].map(isNew)).toEqual([false, false, true]);
    expect([learnedToday(r, noon(1)), learnedToday(r, noon(2))]).toEqual([1, 0]);
  });
  test('building stays after its first moves', () => {
    const s = { ...stats, [keyOf(after('e4 e5 f4'))]: '100 e5f4:60:50 d7d5:40:50' };
    expect(gaps(king.cards, 'w', s, 0.02, king.start).map((g) => g.line.at(-1))).toEqual(['d7d5']);
  });
  test('a game is compared with the one it fits best', () => {
    const r = rep(king, morra);
    expect(bestDeparture(r, 'w', moves('e4 c5 d4 cxd4 Nf3'))).toMatchObject({ kind: 'forgot', ply: 4, saved: 'c3', named: { id: 'morra' } });
    expect(bestDeparture(r, 'w', moves('e4 e5 f4 exf4 Nf3 g5'))).toBeUndefined();
    expect(bestDeparture(r, 'w', moves('d4 Nf6'))?.named).toBeUndefined();
    // The King's Gambit has nothing against 1...c5, the Smith-Morra does.
    expect(bestDeparture(r, 'w', moves('e4 c5 Nf3'))).toMatchObject({ kind: 'forgot', saved: 'd4', named: { id: 'morra' } });
    expect(bestDeparture(r, 'b', moves('e4 c5'))).toBeUndefined();
  });
  test('two devices keep each other’s, and a deleted one stays deleted', () => {
    const other = { ...king, name: 'Renamed', t: 5, cards: { ...king.cards } };
    removeAnswer(other.cards, after('e4 e5 f4 exf4'), 2000);
    for (const m of [merge(rep(king), rep(other, morra)), merge(rep(other, morra), rep(king))]) {
      expect(Object.keys(m.named).sort()).toEqual(['king', 'morra']);
      expect(m.named.king.name).toBe('Renamed');
      expect(answer(m.named.king.cards, after('e4 e5 f4 exf4'))).toBeUndefined();
      expect(answer(m.named.king.cards, after('e4 e5'))?.move).toBe('f2f4');
    }
    const gone = rep({ ...king, cards: {}, gone: true, t: 9 });
    expect(namedOf(merge(rep(other), gone), 'w')).toEqual([]);
    expect(namedOf(merge(gone, rep(other)), 'w')).toEqual([]);
  });
  test('survives saving, without damaged parts', () => {
    expect(clean(JSON.parse(JSON.stringify(rep(king, morra))))).toEqual(rep(king, morra));
    expect(clean({ named: { king: { ...king, start: ['e2e4', 'e2e4', 'x'] }, '1': king, a: null, b: { ...king, color: 'x' } } }).named).toEqual({ king: { ...king, start: ['e2e4'] } });
  });
  test('a file can hold several, in as many games as it likes', () => {
    const file = `${toPgn(king.cards, 'w', { ...king, name: 'King "x" Gambit', about: 'Open the\nf-file.' })}\n${toPgn(morra.cards, 'w', morra)}\n[Event "more"]\n[Repertoire "morra"]\n[Orientation "White"]\n\n1. e4 c5 2. d4 e6 3. d5 *\n`;
    const [a, b, ...rest] = namedIn(file);
    expect(rest).toEqual([]);
    expect(a).toMatchObject({ name: "King 'x' Gambit", color: 'w', start: king.start, about: 'Open the f-file.' });
    const cards: Cards = {};
    importPgn(cards, 'w', b.text);
    expect(answer(cards, after('e4 c5 d4 e6'))?.move).toBe('d4d5');
    expect(answer(cards, after('e4 c5 d4 cxd4'))?.move).toBe('c2c3');
    expect(answer(cards, after('e4 e5'))).toBeUndefined();
    expect(namedIn(toPgn(king.cards, 'w'))).toEqual([]);
  });
  test('a file can take the place of a repertoire', () => {
    const file = '[Repertoire "x"]\n[Replace "Yes"]\n\n1. e4 e5 2. Nf3 {New note.} Nc6 3. Bb5 *\n';
    const [part] = namedIn(file);
    expect(part.replace).toBe(true);
    expect(namedIn(file.replace('Yes', 'No'))[0].replace).toBe(false);
    const old = cardsFrom('w', 'e4 e5 Nf3 Nc6 Bc4', 'e4 c5 c3');
    const learned = (pgn: string) => { const k = keyOf(after(pgn)); old[k] = { ...old[k], s: 5, note: 'Mine.' }; };
    learned(''); learned('e4 e5'); learned('e4 e5 Nf3 Nc6');
    const next: Cards = {};
    importPgn(next, 'w', part.text, 2000);
    const out = replaceCards(old, next, 2000);
    expect(answer(out, START)).toBe(old[keyOf(START)]);
    expect(answer(out, after('e4 e5'))).toMatchObject({ move: 'g1f3', s: 5, note: 'New note.', t: 2000 });
    expect(answer(out, after('e4 e5 Nf3 Nc6'))).toEqual({ move: 'f1b5', step: 0, due: 2000, t: 2000 });
    expect(answer(out, after('e4 c5'))).toBeUndefined();
    // The removal wins over the old copy on another device.
    expect(out[keyOf(after('e4 c5'))]).toMatchObject({ move: '', t: 2000 });
  });
});
