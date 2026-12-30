import { Chess } from 'chess.js';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import bookData from '../src/data/openings.json';
import { accuracy } from '../src/review/accuracy';
import { classify } from '../src/review/classify';
import { EnginePool, Opponent, parseInfo } from '../src/review/engine';
import { explain } from '../src/review/explain';
import { checkFen, isFen, parseGame, splitPgn } from '../src/review/game';
import { exchangeGain } from '../src/review/material';
import { gameRating, rapidShare } from '../src/review/rating';
import { openingName, reviewGame, type Book } from '../src/review/review';
import type { Game, Line, PosEval } from '../src/review/types';
import { NOVICE, OPERA } from './games';
import { fromText, summarize } from '../src/import';
import { nodeTransport } from '../server/node-engine';

const START = new Chess().fen();
const move = (san: string, fen = START) => new Chess(fen).move(san);
const pos = (...lines: Line[]): PosEval => ({ depth: 16, lines });
const cp = (v: number, uci = 'a2a3'): Line => ({ cp: v, pv: [uci] });

describe('classify', () => {
  // Quiet white move; 0 → x centipawns for White.
  test.each([[0, 'excellent'], [-10, 'excellent'], [-40, 'good'], [-80, 'inaccuracy'], [-150, 'mistake'], [-400, 'blunder']])('0 → %i is %s', (after, cls) => {
    expect(classify({ move: move('h3'), before: pos(cp(0), cp(0)), after: pos(cp(after)) }).cls).toBe(cls);
  });
  test("Black's losses count the other way round", () => {
    const m = move('h6', move('e4').after);
    expect(classify({ move: m, before: pos(cp(0, 'e7e5')), after: pos(cp(400)) }).cls).toBe('blunder');
    expect(classify({ move: m, before: pos(cp(0, 'e7e5')), after: pos(cp(-400)) }).loss).toBe(0);
  });
  test('the only move that keeps the balance is great', () => {
    expect(classify({ move: move('h3'), before: pos(cp(0, 'h2h3'), cp(-500)), after: pos(cp(0)) }).cls).toBe('great');
    expect(classify({ move: move('h3'), before: pos(cp(0, 'h2h3'), cp(-20)), after: pos(cp(0)) }).cls).toBe('best');
  });
  test('failing to punish a blunder is a miss, unless it loses', () => {
    const prev = { move: move('e4'), loss: 0.3 };
    expect(classify({ move: move('h3'), before: pos(cp(500)), after: pos(cp(20)), prev }).cls).toBe('miss');
    expect(classify({ move: move('h3'), before: pos(cp(500)), after: pos(cp(-500)), prev }).cls).toBe('blunder');
  });
  test('book moves', () => expect(classify({ move: move('e4'), before: pos(cp(20)), after: pos(cp(20)), opening: '' }).cls).toBe('book'));
});

test('exchangeGain sees defenders and pins', () => {
  expect(exchangeGain(new Chess('4k3/8/3p4/4p3/8/5N2/8/4K3 w - - 0 1'), 'e5')).toBe(0);
  expect(exchangeGain(new Chess('4k3/8/8/4p3/8/5N2/8/4K3 w - - 0 1'), 'e5')).toBe(1);
  expect(exchangeGain(new Chess('4r1k1/8/8/2p5/4N3/8/8/4K3 w - - 0 1'), 'c5')).toBe(0);
});

test('parseInfo', () => {
  expect(parseInfo('info depth 9 seldepth 12 multipv 2 score cp -31 nodes 1 pv e7e5 g1f3', 'b')).toEqual({ depth: 9, pvIndex: 1, line: { cp: 31, pv: ['e7e5', 'g1f3'] } });
  expect(parseInfo('info depth 9 multipv 1 score cp 5 lowerbound nodes 1 pv e2e4', 'w')).toBeUndefined();
});

test('the bot answers with a legal move, and says so when it was stopped', async () => {
  const bot = new Opponent(nodeTransport(), 1500);
  const c = new Chess();
  for (let i = 0; i < 3; i++) c.move(await bot.move(c.history({ verbose: true }).map((m) => m.lan)));
  expect(c.history()).toHaveLength(3);
  const late = bot.move([]);
  bot.close();
  await expect(late).rejects.toThrow('closed');
  await expect(bot.move([])).rejects.toThrow('closed');
}, 30_000);

test('PGN handling', () => {
  expect(splitPgn(`${OPERA}\n\n${NOVICE}`)).toHaveLength(2);
  expect(parseGame(NOVICE).nodes[1].clock).toBe('0:09:58');
  expect(() => parseGame('hello')).toThrow();
  expect(() => parseGame('')).toThrow(/No moves/);
});

test('FEN handling', async () => {
  const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 2 3';
  expect(isFen(fen)).toBe(true);
  expect([NOVICE, 'hello', 'https://lichess.org/abcdefgh', '1. e4 e5'].some(isFen)).toBe(false);
  const [one, ...rest] = await fromText(` ${fen}\n`);
  expect(rest).toHaveLength(0);
  expect(one.toMove).toBe('Black');
  expect(parseGame(one.pgn)).toMatchObject({ startFen: fen, nodes: [{ ply: 0, fen }] });
  expect(await fromText(`${fen}\r\n\r\n${START}\n`)).toHaveLength(2);
  expect(summarize(NOVICE).toMove).toBeUndefined();
  expect(summarize(`[FEN "${fen}"]\n\n3... Nf6 *`).toMove).toBeUndefined();

  // Missing fields are filled in, and castling rights that don't fit the board are dropped.
  expect(checkFen(START.split(' ')[0])).toBe(START);
  expect(checkFen('4k3/8/8/8/8/8/8/4K2R w KQkq -')).toBe('4k3/8/8/8/8/8/8/4K2R w K - 0 1');
  expect(() => checkFen('8/8/8/8/8/8/8/4K3 w - - 0 1')).toThrow("That FEN isn't valid: missing black king.");
  expect(() => checkFen('4k3/4R3/8/8/8/8/8/4K3 w - - 0 1')).toThrow("Black is in check, but it is White's turn");
  expect(() => checkFen('qqqqkqqq/qqqqqqqq/qqqqqqqq/8/8/8/8/4K3 b - - 0 1')).toThrow('more than 16 pieces');
  const over = (f: string) => parseGame(`[FEN "${f}"]\n\n*`).nodes[0].over;
  expect(over('7k/5KQ1/8/8/8/8/8/8 b - - 0 1')).toBe('checkmate');
  expect(over('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1')).toBe('draw');
});

describe('with Stockfish', () => {
  let pool: EnginePool;
  beforeAll(() => { pool = new EnginePool(4, nodeTransport); });
  afterAll(() => pool.close());
  const review = async (pgn: string): Promise<Game> => {
    const g = parseGame(pgn);
    await reviewGame(g, 14, pool, bookData as Book, () => {});
    return g;
  };

  test("scholar's mate", async () => {
    const g = await review(NOVICE);
    expect(g.nodes[6].review!.cls).toBe('blunder');
    expect(explain(g.nodes[6], g.nodes[5])).toBe('This allows Qxf7#, with a forced mate in 1.');
    expect(g.nodes[7].review!.cls).toBe('best');
    expect(gameRating(g, 'w')).toBeUndefined();
    expect(accuracy(g, 'w')!).toBeGreaterThan(accuracy(g, 'b')! + 30);
  }, 60000);

  test('a position without moves', async () => {
    const g = await review('[FEN "6k1/5ppp/8/8/8/8/8/R3K3 w Q - 0 1"]\n\n*');
    expect(g.nodes[0].eval!.lines[0]).toMatchObject({ mate: 1, pv: ['a1a8'] });
  }, 60000);

  test("Morphy's opera game", async () => {
    const g = await review(OPERA);
    expect(openingName(g.nodes)).toMatch(/Philidor/);
    expect(g.nodes[31].move!.san).toBe('Qb8+');
    expect(g.nodes[31].review!.cls).toBe('brilliant');
    expect(g.nodes[32].review!.cls).toBe('forced');
    expect(g.nodes.slice(1).every((n) => n.review)).toBe(true);
    // Morphy outplayed his opponents, and the comparison follows the players' own ratings.
    expect(gameRating(g, 'w')!.compared).toBe(false);
    expect(gameRating(g, 'w')!.value).toBeGreaterThan(gameRating(g, 'b')!.value);
    const rated = (elo: number) => gameRating({ ...g, headers: { WhiteElo: String(elo) } }, 'w')!.value;
    expect(rated(2000)).toBeGreaterThan(rated(1000));
  }, 60000);
});

test('time controls', () => {
  expect(['600', '180+2', '300+10', '1/86400', '-'].map(rapidShare)).toEqual([1, 0, 1, 1, 0.48]);
});
