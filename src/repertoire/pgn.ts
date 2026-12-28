import { Chess, type Color, type Move } from 'chess.js';
import { play } from '../review/material';
import { answer, keyOf, NOTE_LENGTH, saveLine, START, tree, type Cards } from './model';

interface Branch { move?: Move; next: Map<string, Branch> }

/** The whole repertoire of one colour as a single PGN game with variations, which Lichess studies and other opening tools can read. */
export function toPgn(cards: Cards, color: Color): string {
  const root: Branch = { next: new Map() };
  for (const line of tree(cards, color).lines) {
    let at = root;
    const c = new Chess();
    for (const uci of line) {
      const move = play(c, uci)!;
      if (!at.next.has(uci)) at.next.set(uci, { move, next: new Map() });
      at = at.next.get(uci)!;
    }
  }
  const out: string[] = [];
  // A move number is needed before White's moves, and before Black's after anything but a move.
  const write = (b: Branch, numbered: boolean): boolean => {
    const m = b.move!;
    const no = m.before.split(' ')[5];
    out.push(`${m.color === 'w' ? `${no}. ` : numbered ? `${no}... ` : ''}${m.san}`);
    const note = m.color === color ? answer(cards, m.before)?.note : undefined;
    if (note) out.push(`{ ${note.replace(/[{}]/g, '').replace(/\s+/g, ' ')} }`);
    return !!note;
  };
  const follow = (from: Branch, numbered: boolean) => {
    for (let at = from; at.next.size; ) {
      const [main, ...others] = at.next.values();
      numbered = write(main, numbered);
      for (const o of others) {
        out.push('(');
        follow(o, write(o, true));
        out.push(')');
        numbered = true;
      }
      at = main;
    }
  };
  follow(root, true);
  const text = out.join(' ').replace(/\( /g, '(').replace(/ \)/g, ')');
  const name = color === 'w' ? 'White' : 'Black';
  return `[Event "${name} repertoire"]\n[Site "?"]\n[Date "????.??.??"]\n[Round "?"]\n[White "?"]\n[Black "?"]\n[Result "*"]\n[Orientation "${name}"]\n\n${text} *\n`;
}

export interface Imported { added: number; /** Moves in the file that differ from an answer you already had. */ kept: { file: Move; yours: string }[]; /** Moves that could not be read. */ unreadable: number }

/** Adds one colour's moves from a PGN, variations included. Answers you already have stay, and what the file plays after a different move is left out. */
export function importPgn(cards: Cards, color: Color, text: string, now = Date.now()): Imported {
  const out: Imported = { added: 0, kept: [], unreadable: 0 };
  const before = new Set(Object.keys(cards).filter((k) => cards[k].move));
  const met = new Set<string>();
  interface At { fen: string; previous: string; /** Off the repertoire, now and before the last move. */ off: boolean; wasOff: boolean; /** After something that can't be followed. */ broken: boolean; /** Right after a move that made no sense. */ failed: boolean }
  const start: At = { fen: START, previous: START, off: false, wasOff: false, broken: false, failed: false };
  let at = start;
  let last: Move | undefined;
  let stack: At[] = [];
  let headers = false;
  const restart = () => { at = start; last = undefined; stack = []; };
  for (const token of text.replace(/\r/g, '').match(/\{[^}]*\}|;[^\n]*|^[ \t]*\[\w+[ \t]+".*"\][ \t]*$|[()]|[^\s(){};]+/gm) ?? []) {
    const header = /^\s*\[(\w+)\s+"(.*)"\]\s*$/.exec(token);
    if (header) {
      if (!headers) restart();
      headers = true;
      if (header[1] === 'FEN' && keyOf(header[2]) !== keyOf(START)) at = { ...start, broken: true };
      continue;
    }
    headers = false;
    if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(token)) { if (!stack.length) restart(); continue; }
    if (token === '(') {
      stack.push(at);
      // An alternative to a move that made no sense starts where that move should have been played.
      at = at.failed ? { ...at, broken: false, failed: false } : { ...at, fen: at.previous, off: at.wasOff };
      last = undefined;
      continue;
    }
    if (token === ')') { at = stack.pop() ?? at; last = undefined; continue; }
    if (token[0] === '{') {
      // A comment belongs to the move before it. Text in [%…] is for programs, such as clocks and arrows.
      const note = token.slice(1, -1).replace(/\[%[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
      const card = last && !at.off && last.color === color ? cards[keyOf(last.before)] : undefined;
      if (note && card && !card.note && card.t === now) card.note = note.slice(0, NOTE_LENGTH);
      continue;
    }
    const san = token.replace(/^\d+\.+/, '').replace(/[!?]+$/, '').replace(/^0-0-0/, 'O-O-O').replace(/^0-0/, 'O-O');
    // A null move: "what if they pass". No real position follows from it.
    const pass = /^(--|Z0)$/.test(san);
    if (!pass && !/^(O-O|[a-hKQRBN].*\d)/.test(san)) continue;
    if (at.broken || pass) { at = { ...at, broken: true, failed: false }; continue; }
    let m: Move;
    try { m = new Chess(at.fen).move(san); } catch { out.unreadable++; at = { ...at, broken: true, failed: true }; last = undefined; continue; }
    let off = at.off;
    if (!off && m.color === color) {
      const saved = answer(cards, m.before);
      const key = keyOf(m.before);
      if (!saved) out.added += saveLine(cards, color, [m], now);
      else if (saved.move !== m.lan) {
        off = true;
        if (before.has(key) && !met.has(key)) out.kept.push({ file: m, yours: play(new Chess(m.before), saved.move)?.san ?? saved.move });
        met.add(key);
      }
    }
    last = m;
    at = { fen: m.after, previous: m.before, off, wasOff: at.off, broken: false, failed: false };
  }
  return out;
}
