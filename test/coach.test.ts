import { expect, test } from 'vitest';
import { describe as position, describeBoard, describeRepertoire, parseMoves, type State } from '../mcp/coach';
import { saveLine } from '../src/repertoire/model';

const state = (mode = 'explore', moves: string[] = []): State => {
  const s: State = { repertoire: { w: {}, b: {} }, savedAt: Date.now(), board: { open: true, color: 'w', band: 1, moves, mode } };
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
