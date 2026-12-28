import { Chess } from 'chess.js';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import bookData from '../src/data/openings.json';
import { accuracy } from '../src/review/accuracy';
import { classify } from '../src/review/classify';
import { EnginePool, parseInfo } from '../src/review/engine';
import { explain } from '../src/review/explain';
import { parseGame, splitPgn } from '../src/review/game';
import { exchangeGain } from '../src/review/material';
import { gameRating, rapidShare } from '../src/review/rating';
import { openingName, reviewGame, type Book } from '../src/review/review';
import type { Game, Line, PosEval } from '../src/review/types';
import { NOVICE, OPERA } from './games';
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

test('PGN handling', () => {
  expect(splitPgn(`${OPERA}\n\n${NOVICE}`)).toHaveLength(2);
  expect(parseGame(NOVICE).nodes[1].clock).toBe('0:09:58');
  expect(() => parseGame('hello')).toThrow();
  expect(() => parseGame('')).toThrow(/No moves/);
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
