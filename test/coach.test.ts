import { expect, test } from 'vitest';
import { describe as position, describeBoard, describeRepertoire, parseMoves, type State } from '../mcp/coach';
import { saveLine } from '../src/repertoire/model';

const state = (mode = 'explore', moves: string[] = []): State => {
  const s: State = { repertoire: { w: {}, b: {}, named: {} }, savedAt: Date.now(), board: { open: true, color: 'w', book: '', band: 1, moves, mode } };
  for (const l of ['e4 e5 Nf3', 'e4 c5 Nf3 d6 d4']) saveLine(s.repertoire.w, 'w', parseMoves(l));
  return s;
};

test('reads moves with and without numbers, and names the one that is wrong', () => {
  expect(parseMoves('1. e4 c5 2.Nf3').map((m) => m.lan)).toEqual(['e2e4', 'c7c5', 'g1f3']);
  expect(parseMoves('1... e4').map((m) => m.lan)).toEqual(['e2e4']);
  expect(() => parseMoves('e4 e5 Ke3')).toThrow('"Ke3" is not a legal move after "1. e4 e5"');
});

test('shows the opponent’s moves with the saved answers', () => {
  const t = position(state(), 'e4');
  expect(t).toMatch(/- e5: .*saved answer Nf3/);
  expect(t).toMatch(/- c6: .*no saved answer/);
});

test('uses the position on the board, and asks for hints only while the user is trying', () => {
  expect(describeBoard(state('guess', ['e2e4', 'e7e5']))).toMatch(/do not name a move[\s\S]*1\. e4 e5[\s\S]*Saved move here: Nf3/);
  expect(describeBoard(state('explore', ['e2e4']))).not.toContain('do not');
});

test('lists saved lines, whole or from one position', () => {
  expect(describeRepertoire(state())).toContain('4 saved moves in 2 lines');
  expect(describeRepertoire(state(), 'w', '1. e4 c5')).toContain('2 saved moves in 1 line');
  expect(describeRepertoire(state(), 'b')).toBe('Nothing is saved for Black yet.');
});

test('knows the named repertoires', () => {
  const s = state();
  s.repertoire.named.k = { id: 'k', name: 'King’s Gambit', color: 'w', start: ['e2e4', 'e7e5', 'f2f4'], about: '', cards: {}, t: 1 };
  saveLine(s.repertoire.named.k.cards, 'w', parseMoves('e4 e5 f4 exf4 Nf3'));
  expect(describeRepertoire(s)).toContain('Other White repertoires: King’s Gambit.');
  expect(describeRepertoire(s, 'w', '', 'king’s gambit')).toContain('White repertoire “King’s Gambit”: 1 saved moves in 1 line');
  expect(() => describeRepertoire(s, 'w', '', 'x')).toThrow('There is: the main one, King’s Gambit.');
  s.board.book = 'k';
  expect(position(s, 'e4 e5')).toContain('Saved move here: f4');
  expect(describeRepertoire(s, 'w', '', '')).toContain('4 saved moves in 2 lines');
});
