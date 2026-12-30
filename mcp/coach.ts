// What the MCP tools say. Everything is read from the copy of the Openings page the local app keeps (server/openings.ts).
import fs from 'node:fs';
import { Chess, type Color, type Move } from 'chess.js';
import { answer, clean, gaps, keyOf, movesPlayed, namedOf, START, tree, type Repertoire, type Stats } from '../src/repertoire/model.ts';
import { EnginePool } from '../src/review/engine.ts';
import { play } from '../src/review/material.ts';
import { formatLine, lineEp } from '../src/review/score.ts';
import type { Line, PosEval } from '../src/review/types.ts';
import { nodeTransport } from '../server/node-engine.ts';
import { STATE_FILE } from '../server/openings.ts';

export interface Board { open: boolean; color: Color; /** The named repertoire that is open, or empty for the main one. */ book: string; band: number; moves: string[]; mode: string }
export interface State { repertoire: Repertoire; board: Board; savedAt: number }

const BANDS = ['below 800', '800–1200', '1200–1600', '1600–2000', 'above 2000', '1800–2200'];
const load = <T>(path: string): T => JSON.parse(fs.readFileSync(new URL(path, import.meta.url), 'utf8')) as T;
let names: Record<string, string> | undefined;
const stats = new Map<number, Stats>();
const statsFor = (band: number) => stats.get(band) ?? stats.set(band, load<Stats>(`../public/book/${band}.json`)).get(band)!;

/** With `optional`, an app that was never opened counts as an empty repertoire. */
export function readState(optional = false): State {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch {
    if (optional) raw = {}; else
    throw new Error('Nothing is saved yet. Ask the user to start the local app (npm start in the project folder) and open http://localhost:5173/#openings. A repertoire built on the public website is kept in that website only and is not visible here.');
  }
  const b = raw.board ?? {};
  return {
    repertoire: clean(raw.repertoire), savedAt: Number(raw.savedAt) || 0,
    board: { open: !!b.open, color: b.color === 'b' ? 'b' : 'w', book: String(b.book ?? ''), band: BANDS[b.band] ? b.band : 1, moves: Array.isArray(b.moves) ? b.moves.map(String) : [], mode: String(b.mode ?? '') },
  };
}

/** The named repertoire that is open for a colour, if any. */
const openFor = (state: State, color: Color) => namedOf(state.repertoire, color).find((n) => n.id === state.board.book);

// ---------- positions ----------
/** Reads "1. e4 c5 2. Nf3" or "e4 c5 Nf3". */
export function parseMoves(text: string): Move[] {
  const c = new Chess();
  return text.replace(/\d+\.+/g, ' ').split(/[\s,]+/).filter(Boolean).map((san) => {
    try { return c.move(san); } catch { throw new Error(`"${san}" is not a legal move after "${numbered(c.history()) || 'the start'}".`); }
  });
}
const fromUci = (ucis: string[]) => { const c = new Chess(); return ucis.map((u) => play(c, u)).filter((m) => !!m); };
const numbered = (sans: string[], from = 0) => sans.map((s, i) => ((from + i) % 2 === 0 ? `${(from + i) / 2 + 1}. ${s}` : i ? s : `${(from + i + 1) / 2}... ${s}`)).join(' ');
const text = (moves: Move[]) => numbered(moves.map((m) => m.san)) || 'starting position';
function opening(moves: Move[]) {
  names ??= load<Record<string, string>>('../src/data/openings.json');
  for (let i = moves.length; i > 0; i--) { const n = names[keyOf(moves[i - 1].after)]; if (n) return n; }
  return '';
}
const side = (c: Color) => (c === 'w' ? 'White' : 'Black');
const sanOf = (fen: string, uci: string) => play(new Chess(fen), uci)?.san ?? uci;
const percent = (share: number) => `${Math.round(share * 100) || '<1'}%`;
const lineFor = (state: State, moves?: string) => (moves === undefined ? fromUci(state.board.moves) : parseMoves(moves));

/** A position with what people play there and what the user has saved. */
export function describe(state: State, movesText?: string): string {
  const moves = lineFor(state, movesText);
  const { color, band } = state.board;
  const named = openFor(state, color);
  const cards = named?.cards ?? state.repertoire[color];
  const fen = moves.at(-1)?.after ?? START;
  const turn = new Chess(fen).turn();
  const played = movesPlayed(statsFor(band), fen);
  const saved = answer(cards, fen);
  const rows = played.moves.slice(0, 10).map((m) => {
    const mv = play(new Chess(fen), m.uci)!;
    const reply = turn === color ? undefined : answer(cards, mv.after);
    return `- ${mv.san}: played ${percent(m.share)}, ${side(color)} scores ${Math.round(100 * (color === 'w' ? m.white : 1 - m.white))}%${turn === color ? (saved?.move === m.uci ? ' (the saved move)' : '') : reply ? `; saved answer ${sanOf(mv.after, reply.move)}` : '; no saved answer'}`;
  });
  return [
    `Position: ${text(moves)}${opening(moves) ? ` (${opening(moves)})` : ''}`, `FEN: ${fen}`,
    `The user plays ${side(color)}, with ${named ? `the repertoire “${named.name}”` : 'their main repertoire'} open. ${side(turn)} is to move${turn === color ? ', so it is the user’s turn' : ''}.`,
    ...(turn === color ? [saved ? `Saved move here: ${sanOf(fen, saved.move)}` : 'No saved move here yet.'] : []),
    rows.length ? `What players rated ${BANDS[band]} do here (${played.games} chess.com games):\n${rows.join('\n')}` : 'Too few games reach this position for statistics.',
  ].join('\n');
}

export function describeBoard(state: State): string {
  const mode: Record<string, string> = {
    guess: 'The user is building and is trying to find a move without help. Give hints and ideas, but do not name a move unless they ask for it.',
    ask: 'The user is practising from memory. Do not reveal the saved move unless they ask for it.',
    play: 'The user is playing a game against the bot and is past their saved lines. Explain plans and ideas, but do not name a move unless they ask for it.',
    check: 'The user just tried the last move shown and is choosing which move to save instead of, or including, that one.',
  };
  const minutes = Math.round((Date.now() - state.savedAt) / 60_000);
  return [
    `Board last changed ${minutes < 1 ? 'just now' : `${minutes} min ago`}.${state.board.open ? '' : ' The Openings page is closed now; this is the last position shown.'}`,
    ...(mode[state.board.mode] ? [mode[state.board.mode]] : []), describe(state),
  ].join('\n');
}

// ---------- the repertoire ----------
const LISTED = 150;
export function describeRepertoire(state: State, color: Color = state.board.color, from = '', name?: string): string {
  const all = namedOf(state.repertoire, color);
  const named = name === undefined ? openFor(state, color) : all.find((n) => n.name.toLowerCase() === name.toLowerCase());
  if (name && !named) throw new Error(`There is no ${side(color)} repertoire called "${name}". There is: ${['the main one', ...all.map((n) => n.name)].join(', ')}.`);
  const cards = named?.cards ?? state.repertoire[color];
  const others = [...(named ? ['the main one'] : []), ...all.filter((n) => n !== named).map((n) => n.name)];
  const start = from ? parseMoves(from).map((m) => m.lan) : named?.start ?? [];
  const { spots, lines } = tree(cards, color, start);
  const also = others.length ? [`Other ${side(color)} repertoires: ${others.join(', ')}.`] : [];
  if (!spots.length) return [`Nothing is saved ${named ? `in “${named.name}”` : `for ${side(color)}`}${from ? ' from here' : ''} yet.`, ...also].join('\n');
  const s = statsFor(state.board.band);
  const missing = [0.04, 0.02, 0.01, 0.005].map((min) => gaps(cards, color, s, min, start)).find((g) => g.length) ?? [];
  return [
    `${side(color)} repertoire${named ? ` “${named.name}”` : ''}${from ? ` from ${text(parseMoves(from))}` : ''}: ${spots.length} saved moves in ${lines.length} ${lines.length === 1 ? 'line' : 'lines'}.`,
    ...lines.slice(0, LISTED).map((l) => { const m = fromUci(l); return `- ${text(m)}${opening(m) ? ` (${opening(m)})` : ''}`; }),
    ...(lines.length > LISTED ? [`${lines.length - LISTED} more lines; give "from" to see one part.`] : []),
    ...(missing.length ? [`Most common positions without a saved answer, for opponents rated ${BANDS[state.board.band]}:`, ...missing.slice(0, 10).map((g) => `- ${text(fromUci(g.line))} (about ${percent(g.chance)} of games${named?.start.length ? ' that reach its start' : ''})`)] : []),
    ...also,
  ].join('\n');
}

// ---------- Stockfish ----------
let pool: EnginePool | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
export function closeEngine() { clearTimeout(idle); pool?.close(); pool = undefined; }
async function evaluate(fen: string, depth: number): Promise<PosEval> {
  const c = new Chess(fen);
  if (c.isGameOver()) return { depth: 0, lines: [], over: c.isCheckmate() ? 'checkmate' : 'draw' };
  clearTimeout(idle);
  pool ??= new EnginePool(1, () => nodeTransport('stockfish-19-single'), 4);
  try { return await pool.analyse({ startFen: fen, moves: [], turn: c.turn(), depth }); } catch (e) { closeEngine(); throw e; }
  // The engine takes a few hundred MB of memory, so it doesn't stay around for long.
  finally { clearTimeout(idle); idle = setTimeout(closeEngine, 120_000); }
}

export async function analyse(state: State, movesText?: string, compare = '', depth = 18): Promise<string> {
  const moves = lineFor(state, movesText);
  const fen = moves.at(-1)?.after ?? START;
  const c = new Chess(fen);
  if (c.isGameOver()) return `The game is over after ${text(moves)}.`;
  const turn = c.turn();
  // Check every move before starting on the slow part.
  const wanted = compare.split(/[\s,]+/).filter(Boolean).map((san) => { try { return new Chess(fen).move(san); } catch { throw new Error(`"${san}" is not a legal move after "${text(moves)}".`); } });
  const best = await evaluate(fen, depth);
  const show = (l: Line) => { const b = new Chess(fen); const sans = l.pv.slice(0, 8).map((u) => play(b, u)?.san).filter((s) => !!s) as string[]; return `- ${sans[0]} ${formatLine(l)}: ${numbered(sans, moves.length)}`; };
  const out = [`Stockfish 19, depth ${best.depth}, after ${text(moves)}. ${side(turn)} is to move. Scores are in pawns from White’s side (plus is good for White).`, 'Best moves:', ...best.lines.map(show)];
  if (wanted.length) out.push('Compared with the best move:');
  for (const m of wanted) {
    const known = best.lines.find((l) => l.pv[0] === m.lan);
    const after = known ? undefined : await evaluate(m.after, depth);
    if (after?.over) { out.push(`- ${m.san}: ${after.over === 'checkmate' ? 'checkmate' : 'a draw'}`); continue; }
    const line = known ?? { ...after!.lines[0], pv: [m.lan, ...after!.lines[0].pv] };
    const loss = Math.max(0, lineEp(best.lines[0], turn) - lineEp(line, turn));
    out.push(`${show(line)} [${loss <= 0.02 ? 'about as good' : loss <= 0.05 ? 'good' : loss <= 0.1 ? 'inaccuracy' : loss <= 0.2 ? 'mistake' : 'blunder'}]`);
  }
  return out.join('\n');
}
