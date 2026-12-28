import type { Api } from '@lichess-org/chessground/api';
import type { DrawShape } from '@lichess-org/chessground/draw';
import type { Key } from '@lichess-org/chessground/types';
import { Chess, type Color, type Move } from 'chess.js';
import { HOSTED } from '../chesscom';
import { ChessComGames } from '../import';
import { browserTransport, EnginePool, loadNetwork } from '../review/engine';
import { parseGame } from '../review/game';
import { play } from '../review/material';
import { ep, formatLine, formatScore, lineEp } from '../review/score';
import type { Line, PosEval } from '../review/types';
import { $, esc, legalDests, option } from '../ui/dom';
import { moveSound } from '../ui/sound';
import { answer, botMove, departure, dueStretches, gaps, habits, keyOf, movesKnown, movesPlayed, nextHabit, nextReply, NOTE_LENGTH, practised, removeAnswer, saveLine, START, tree, type Card, type Gap, type Repertoire, type Spot, type Stats, type Stretch, type Tree } from './model';
import { importPgn, toPgn } from './pgn';
import { onChange, repertoire, setRepertoire } from './store';

interface Host { ground: Api; setEvalBar(white: number, text: string): void }
let host: Host;
let active = false;

const BANDS = ['Below 800', '800–1200', '1200–1600', '1600–2000', 'Above 2000'];
// ---------- state ----------
let tab: 'build' | 'practise' | 'games' = 'build';
let color: Color = localStorage.getItem('openings-color') === 'b' ? 'b' : 'w';
let band = BANDS[Number(localStorage.getItem('openings-band') ?? 1)] ? Number(localStorage.getItem('openings-band') ?? 1) : 1;
/** Whether the bot may also play common moves without a saved answer. */
let anything = localStorage.getItem('openings-bot') === 'anything';
/** While building: save a move that is good enough straight away, without asking. */
let quick = localStorage.getItem('openings-quick') === 'on';
/** Where practice or building starts: the moves to one part of the repertoire, or none for all of it. */
let root: string[] = [];
/** Showing the alternatives to a saved move. */
let changing = false;
/** Writing a note, showing all saved lines, and what the last import did. */
let noting = false;
let listing = false;
let imported = '';
let undoImport: (() => void) | undefined;
let line: Move[] = [];
let at = 0;
let stats: Stats | undefined;
let problem = '';
let names: Record<string, string> = {};
const loaded = new Map<number, Stats>();

const fen = () => (at ? line[at - 1].after : START);
const cards = () => repertoire()[color];
const here = () => line.slice(0, at).map((m) => m.lan);
const mine = () => fen().split(' ')[1] === color;

let version = 0;
const memo = new Map<string, Tree>();
/** The saved lines from a position onwards. */
function saved(from: string[] = []): Tree {
  const key = `${version} ${color} ${from.join(' ')}`;
  let t = memo.get(key);
  if (!t) memo.set(key, (t = tree(cards(), color, from)));
  return t;
}

const knownMemo = new Map<string, number>();
/** How many moves the user knows from a position on, in an average game. */
function known(from: string[] = []): number {
  if (!stats) return 0;
  const key = `${color} ${band} ${from.join(' ')}`;
  let n = knownMemo.get(key);
  if (n === undefined) knownMemo.set(key, (n = movesKnown(cards(), color, stats, from)));
  return n;
}
const isDue = (p: Spot) => answer(cards(), p.fen)!.due <= Date.now();
const dueCount = (from: string[] = []) => saved(from).spots.filter(isDue).length;

/** How common a position must be to need an answer: first one in 25 games, then rarer and rarer. */
const LEVELS = [0.04, 0.02, 0.01, 0.005, 0.0025];
const gapMemo = new Map<string, Gap[]>();
function gapsAt(level: number, from: string[]): Gap[] {
  if (!stats) return [];
  const key = `${color} ${band} ${level} ${from.join(' ')}`;
  let g = gapMemo.get(key);
  if (!g) gapMemo.set(key, (g = gaps(cards(), color, stats, LEVELS[level], from)));
  return g;
}
/** The first level with something left to answer, or -1. */
const levelFor = (from: string[]) => LEVELS.findIndex((_, i) => gapsAt(i, from).length);

async function loadStats() {
  const b = band;
  stats = loaded.get(b);
  problem = '';
  if (stats) return;
  try {
    const r = await fetch(`${import.meta.env.BASE_URL}book/${b}.json`);
    if (!r.ok) throw new Error();
    loaded.set(b, await r.json() as Stats);
  } catch { if (b === band) problem = 'Could not load the move statistics. Check your connection and reload the page.'; }
  if (b !== band) return;
  stats = loaded.get(b);
  render();
}

// ---------- engine ----------
let pool: Promise<EnginePool> | undefined;
const evals = new Map<string, PosEval>();
const running = new Map<string, Promise<PosEval>>();
/** Stockfish's view of a position, or undefined if it's no longer wanted or could not run. */
async function evaluate(at: string, wanted = () => at === fen()): Promise<PosEval | undefined> {
  const c = new Chess(at);
  if (evals.has(at) || c.isGameOver()) return evals.get(at);
  let used: typeof pool;
  try {
    pool ??= loadNetwork('lite').then((wasm) => new EnginePool(1, () => browserTransport('lite', wasm), 3));
    used = pool;
    // Only the position the user stays on is worth the work.
    await new Promise((r) => setTimeout(r, 150));
    if (!active || !wanted() || pool !== used) return;
    let job = running.get(at);
    if (!job) running.set(at, (job = used.then((p) => p.analyse({ startFen: at, moves: [], turn: c.turn(), depth: 16 }, true))));
    evals.set(at, await job);
    running.delete(at);
  } catch {
    // It may have been stopped and started again since.
    if (pool === used) { pool = undefined; running.delete(at); }
  }
  return evals.get(at);
}
/** Whether hints may show: always while looking around, and otherwise only after the user has tried a move or asked. */
const hints = () => (session ? session.state === 'check' || (session.state === 'guess' && session.ideas) : tab === 'build');
async function think() {
  const at = fen();
  if (!evals.has(at) && (await evaluate(at)) && active && hints() && at === fen()) render();
}
function stopEngine() {
  void pool?.then((p) => p.close(), () => {});
  pool = undefined;
  running.clear();
}

// ---------- practice and guided building ----------
interface Session {
  kind: 'review' | 'positions' | 'bot' | 'build';
  /**
   * ask: waiting for the saved move. show: the saved move is shown and has to be played. right: it was correct.
   * guess: no saved answer here, the user tries a move without help. check: how good it was, and which one to save.
   * wait: the program is choosing. end: this line or everything has been played. done: building, all is answered.
   */
  state: 'ask' | 'show' | 'right' | 'wait' | 'end' | 'guess' | 'check' | 'done';
  asked: number;
  right: number;
  /** The wrong move just played, if any. */
  wrong: string;
  /** Positions still to come. */
  queue: Spot[];
  /** Reviewing: the lines it covers, the parts still to come, the one being played, and the building to go back to. */
  lines: string[][];
  stretches: Stretch[];
  stretch?: Stretch;
  resume?: Session;
  /** The part of the repertoire it stays in, as in `root`. */
  root: string[];
  /** Lines the bot hasn't played yet, the one it is playing, and whether it now goes beyond saved lines. */
  pool: string[][];
  target: string[];
  free: boolean;
  /** Building: moves saved in this line and in total, how rare the positions get, lines the user skipped, and moves known before this line. */
  count: number;
  added: number;
  level: number;
  skipped: Set<string>;
  before: number;
  /** Trying a move: whether Stockfish has looked, whether ideas are shown, what was just saved, and how to take that back. */
  judged: boolean;
  ideas: boolean;
  said: string;
  undo: { at: number; key: string; card?: Card }[];
}
let session: Session | undefined;

function shuffle<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}
const begin = (kind: Session['kind']) => {
  session = {
    kind, state: 'wait', root, asked: 0, right: 0, wrong: '', queue: [], lines: [], stretches: [], pool: [], target: [], free: false,
    count: 0, added: 0, level: 0, skipped: new Set(), before: 0, judged: false, ideas: false, said: '', undo: [],
  };
  return session;
};

/** Goes through what is due, line by line: from the first due move in a line to its last. */
function startReview(lines = saved(root).lines) {
  begin('review').lines = lines;
  nextStretch();
}

function nextStretch() {
  const s = session!;
  // A move can come up in several lines, so it may have been remembered since.
  const due = (l: string[]) => dueStretches(cards(), color, [l], Date.now(), root.length).length > 0;
  s.stretches = s.stretches.filter((x) => due(x.line.slice(0, x.to)));
  // Moves that were missed are still due, so they come back at the end.
  if (!s.stretches.length) s.stretches = dueStretches(cards(), color, s.lines, Date.now(), root.length);
  s.stretch = s.stretches.shift();
  if (!s.stretch) { s.state = 'end'; return render(); }
  s.state = 'ask';
  arriveAt(s.stretch.line.slice(0, s.stretch.from));
  render();
}

/** The opponent's next move in the line under review. */
function reviewReply() {
  const s = session!;
  const { line: moves, to } = s.stretch!;
  const m = at < to ? play(new Chess(fen()), moves[at]) : undefined;
  if (!m || !answer(cards(), m.after)) return nextStretch();
  push(m);
  s.state = 'ask';
  render();
}

/** Every saved position in random order, those due for practice first. */
function startPositions() {
  begin('positions').queue = shuffle(saved(root).spots).sort((a, b) => Number(isDue(b)) - Number(isDue(a)));
  nextPosition();
}

function nextPosition() {
  const s = session!;
  const spot = s.queue[0];
  if (!spot) { s.state = 'end'; return render(); }
  s.state = 'ask';
  arriveAt(spot.line);
  render();
}

/** Sets up a position one move back, so the opponent's move is seen being played. */
function arriveAt(moves: string[]) {
  setLine(moves);
  if (at) {
    host.ground.set({ animation: { enabled: false } });
    host.ground.set({ fen: line[at - 1].before });
    host.ground.set({ animation: { enabled: true } });
    knock(line[at - 1]);
  }
}

const LINE = 5;
function startBuilding() {
  const s = begin('build');
  const level = levelFor(root);
  s.level = Math.max(0, level);
  if (level >= 0) return nextBuild();
  setLine(root);
  // Nothing is left to answer, unless this is beyond the statistics: then go on from the end of the saved line.
  if (movesPlayed(stats ?? {}, fen()).games) { s.level = LEVELS.length - 1; s.state = 'done'; return render(); }
  if (!mine()) return void programReply();
  const saved = play(new Chess(fen()), answer(cards(), fen())?.move ?? '');
  if (!saved) return guess();
  push(saved);
  void programReply();
}

/** Goes to the most common position that still has no answer. */
function nextBuild() {
  const s = session!;
  const gap = gapsAt(s.level, root).find((g) => !s.skipped.has(keyOf(g.fen)));
  s.count = 0;
  s.said = '';
  s.undo = [];
  s.before = known();
  if (!gap) { s.state = 'done'; return render(); }
  arriveAt(gap.line);
  guess();
}

function guess() {
  session!.state = 'guess';
  session!.ideas = false;
  render();
}

async function programReply() {
  const s = session!;
  const here = fen();
  if (s.count >= LINE || new Chess(here).isGameOver()) { s.state = 'end'; return render(); }
  s.state = 'wait';
  render();
  let uci = nextReply(cards(), stats ?? {}, here);
  // Too rare for statistics: Stockfish plays instead.
  if (!uci && !movesPlayed(stats ?? {}, here).games) uci = (await evaluate(here))?.lines[0]?.pv[0];
  if (!active || session !== s || s.state !== 'wait' || here !== fen()) return;
  const m = uci && play(new Chess(here), uci);
  const next = m && play(new Chess(m.after), answer(cards(), m.after)?.move ?? '');
  // Still on a saved line that nothing was added to yet: follow it to its end.
  if (m && next && !s.count && at < 80) { push(m, false); push(next); return void programReply(); }
  if (!m || next) { s.state = 'end'; return render(); }
  push(m);
  if (!new Chess(fen()).isGameOver()) return guess();
  s.state = 'end';
  render();
}

/** Winning chances a move gives away compared with the best one, or undefined if Stockfish hasn't said. */
function lossOf(m: Move): number | undefined {
  const best = evals.get(m.before)?.lines;
  const own = best?.find((l) => l.pv[0] === m.lan) ?? evals.get(m.after)?.lines[0];
  return best?.[0] && own ? Math.max(0, lineEp(best[0], m.color) - lineEp(own, m.color)) : undefined;
}
const GOOD = 0.05;

/** Compares the move just tried with Stockfish's best ones. */
async function judge() {
  const s = session!;
  const m = line[at - 1];
  const wanted = () => active && session === s && s.state === 'check' && line[at - 1] === m;
  s.judged = false;
  render();
  await consider(m, wanted);
  if (!wanted()) return;
  s.judged = true;
  if (quick && (lossOf(m) ?? 1) <= GOOD) return pick(m.lan);
  render();
}

async function consider(m: Move, wanted: () => boolean) {
  const best = await evaluate(m.before, wanted);
  if (best && !best.lines.some((l) => l.pv[0] === m.lan)) await evaluate(m.after, wanted);
}

function pick(uci: string) {
  const s = session!;
  const tried = line[at - 1];
  const m = play(new Chess(tried.before), uci)!;
  const key = keyOf(m.before);
  at--;
  s.undo.push({ at, key, card: cards()[key] });
  s.said = m.lan === tried.lan && lossOf(m) !== undefined ? `Saved: ${verdict(m)}.` : `${m.san} is saved.`;
  push(m, m.lan !== tried.lan);
  s.count++;
  s.added++;
  s.state = 'wait';
  change(() => saveLine(cards(), color, [m]));
  setTimeout(() => {
    if (!active || session !== s || s.state !== 'wait' || fen() !== m.after) return;
    if (s.kind === 'build') void programReply(); else void botTurn();
  }, 600);
}

/** Takes back the last saved move and asks for it again. */
function undo() {
  const s = session!;
  const last = s.undo.pop();
  if (!last) return;
  at = last.at;
  line = line.slice(0, at);
  s.count--;
  s.added--;
  s.said = '';
  s.state = 'guess';
  s.ideas = false;
  change(() => { if (last.card?.move) cards()[last.key] = { ...last.card, t: Date.now() }; else removeAnswer(cards(), last.key); });
}

/** Plays through every saved line in random order before repeating any. */
function nextLine() {
  const s = session!;
  if (!s.pool.length) s.pool = shuffle(saved(root).lines);
  s.target = s.pool.shift() ?? [];
  s.free = anything;
  s.said = '';
  s.undo = [];
  setLine(root);
  if (mine()) yourTurn(); else void botTurn();
}

function yourTurn() {
  const over = new Chess(fen()).isGameOver();
  if (!over && !answer(cards(), fen())) return guess();
  session!.state = over ? 'end' : 'ask';
  render();
}

async function botTurn() {
  const s = session!;
  const here = fen();
  s.state = 'wait';
  render();
  const followed = !s.free && line.slice(0, at).every((m, i) => m.lan === s.target[i]);
  let uci = (followed ? s.target[at] : undefined) ?? botMove(cards(), stats ?? {}, here, new Set(line.slice(0, at).map((m) => keyOf(m.before))), s.free);
  if (!uci && s.free) {
    // Too rare for statistics: Stockfish picks one of its better moves.
    const lines = (await evaluate(here))?.lines ?? [];
    const good = lines.filter((l) => Math.abs(lineEp(l, 'w') - lineEp(lines[0], 'w')) < 0.06);
    uci = good[Math.floor(Math.random() * good.length)]?.pv[0];
    if (!active || session !== s || s.state !== 'wait' || here !== fen()) return;
  }
  const m = uci && play(new Chess(here), uci);
  if (!m) { s.state = 'end'; return render(); }
  push(m);
  yourTurn();
}

function grade(fen: string, remembered: boolean) {
  const s = session!;
  const key = keyOf(fen);
  const card = cards()[key];
  s.asked++;
  if (remembered) s.right++;
  const next = card && practised(card, remembered);
  if (next && next !== card) change(() => { cards()[key] = next; });
}

function attempt(m: Move) {
  const s = session!;
  if (s.state === 'guess') { push(m); s.state = 'check'; return void judge(); }
  const card = answer(cards(), fen());
  if (card && m.lan !== card.move) {
    s.wrong = m.san;
    if (s.state === 'ask') reveal(); else render();
    return;
  }
  const helped = s.state === 'show';
  s.wrong = '';
  s.said = '';
  s.state = 'right';
  if (s.kind === 'positions') {
    // A position that needed help comes back a little later.
    const spot = s.queue.shift()!;
    if (helped) s.queue.splice(3, 0, spot);
  }
  push(m);
  if (!helped) grade(m.before, true);
  render();
  setTimeout(() => {
    if (!active || session !== s || s.state !== 'right') return;
    if (s.kind === 'positions') nextPosition(); else if (s.kind === 'review') reviewReply(); else void botTurn();
  }, 500);
}

function reveal() {
  session!.state = 'show';
  grade(fen(), false);
  render();
}

// ---------- the user's games ----------
interface Checked { title: string; detail: string; color: Color; moves: Move[]; ply: number; differs: boolean; text: string }
let checked: { user: string; games: number; list: Checked[]; /** The games themselves, by the colour the user had. */ played: Record<Color, Move[][]>; usual: number } | undefined;
let checking = false;
/** Saving what the user usually plays: how far it is, and then what came of it. */
let adopting = '';
let adopted = '';
const GAMES = 100;

/** The moves the user usually plays where nothing is saved yet. Weak ones are left out if `check` says so. */
async function usualMoves(played: Record<Color, Move[][]>, check?: (m: Move, done: number) => Promise<boolean>): Promise<Move[]> {
  const found: Move[] = [];
  let done = 0;
  for (const c of ['w', 'b'] as const) {
    const trial = { ...repertoire()[c] };
    const seen = habits(played[c]);
    const skip = new Set<string>();
    for (let m = nextHabit(trial, c, seen, skip); m; m = nextHabit(trial, c, seen, skip)) {
      skip.add(keyOf(m.before));
      if (check && !(await check(m, done++))) continue;
      saveLine(trial, c, [m]);
      found.push(m);
    }
  }
  return found;
}

async function adopt() {
  const c = checked!;
  const weak: Move[] = [];
  adopted = '';
  const found = await usualMoves(c.played, async (m, done) => {
    adopting = `Stockfish is checking move ${done + 1} of about ${Math.max(c.usual, done + 1)}…`;
    if (tab === 'games') render();
    await consider(m, () => active);
    const loss = lossOf(m);
    // Without a verdict the engine stopped or the page was left: save nothing rather than something unchecked.
    if (loss === undefined && !new Chess(m.after).isGameOver()) throw new Error('Stockfish stopped before it was finished, so nothing was saved. Try again.');
    if ((loss ?? 0) <= 0.1) return true;
    weak.push(m);
    return false;
  });
  // The user may have saved an answer in the meantime. That one stays.
  const fresh = found.filter((m) => !answer(repertoire()[m.color], m.before));
  change(() => { for (const m of fresh) saveLine(repertoire()[m.color], m.color, [m]); });
  const count = (side: Color) => fresh.filter((m) => m.color === side).length;
  adopted = `${plural(fresh.length, 'move')} saved: ${count('w')} as White and ${count('b')} as Black.${weak.length ? ` Left out because they give away too much: ${weak.map((m) => `${m.san} on move ${m.before.split(' ')[5]}`).join(', ')}. You can find better ones when you build.` : ''}`;
  c.usual = 0;
}

async function checkGames(user: string) {
  const source = new ChessComGames(user);
  const list: Checked[] = [];
  const played: Record<Color, Move[][]> = { w: [], b: [] };
  let games = 0;
  // A new month may only have a few games so far, so look at up to three.
  for (let i = 0; i < 3 && games < GAMES && source.hasMore; i++) {
    for (const g of (await source.more()).slice(0, GAMES - games)) {
      let parsed;
      try { parsed = parseGame(g.pgn); } catch { continue; }
      const { headers, nodes, startFen } = parsed;
      const side: Color | undefined = headers.White?.toLowerCase() === user.toLowerCase() ? 'w' : headers.Black?.toLowerCase() === user.toLowerCase() ? 'b' : undefined;
      if (!side || startFen !== START) continue;
      games++;
      const moves = nodes.slice(1).map((n) => n.move!);
      played[side].push(moves);
      const d = departure(repertoire()[side], side, moves);
      if (!d) continue;
      const no = Math.floor(d.ply / 2) + 1;
      const theirs = moves[d.ply - 1];
      list.push({
        title: `${side === 'w' ? 'White' : 'Black'} vs ${side === 'w' ? g.black : g.white}`, detail: g.detail, color: side, moves, ply: d.ply, differs: d.kind === 'forgot',
        text: d.kind === 'forgot' ? `Move ${no}: you played ${d.played}, your repertoire says ${d.saved}.` : `Move ${no}: no saved answer to ${theirs?.san ?? 'this position'}.`,
      });
    }
  }
  adopted = '';
  checked = { user, games, list, played, usual: (await usualMoves(played)).length };
}

// ---------- changing things ----------
function change(edit: () => void) {
  edit();
  setRepertoire(repertoire());
}

function setLine(ucis: string[]) {
  const c = new Chess();
  line = [];
  for (const u of ucis) { const m = play(c, u); if (!m) break; line.push(m); }
  at = line.length;
}

const knock = (m: Move) => moveSound(!!m.captured, /[+#]$/.test(m.san));

function push(m: Move, sound = true) {
  if (sound) knock(m);
  if (line[at]?.lan !== m.lan) line = [...line.slice(0, at), m];
  at++;
  changing = noting = false;
}

function playMove(m: Move) {
  push(m);
  render();
}

function choose(c: Color) {
  color = c;
  localStorage.setItem('openings-color', c);
  session = undefined;
  imported = '';
  root = [];
  line = [];
  at = 0;
}

// ---------- rendering ----------
const number = (i: number) => (i % 2 === 0 ? `${i / 2 + 1}.` : '');
const lineText = (moves: Move[]) => moves.map((m, i) => `${number(i)}${number(i) ? ' ' : ''}${m.san}`).join(' ');
const sans = (ucis: string[]) => { const c = new Chess(); return ucis.map((u) => play(c, u)!).filter(Boolean); };
const openingOf = (moves: Move[]) => { for (let i = moves.length; i > 0; i--) { const n = names[keyOf(moves[i - 1].after)]; if (n) return n.slice(4); } return ''; };
const openingAt = () => openingOf(line.slice(0, at));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const colorName = () => (color === 'w' ? 'White' : 'Black');

/** Keeps a copy of the repertoire and the board next to the local app, for the MCP server in mcp/. The website doesn't do this. */
let shared = '';
let sharing: ReturnType<typeof setTimeout> | undefined;
function share() {
  if (HOSTED) return;
  clearTimeout(sharing);
  sharing = setTimeout(async () => {
    const body = JSON.stringify({ repertoire: repertoire(), board: { open: active, color, band, moves: here(), mode: session?.state ?? 'explore' } });
    if (body === shared) return;
    shared = body;
    try { await fetch('/api/openings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }); } catch { shared = ''; }
  }, 200);
}

/** What the panel showed last, so it only keeps its scroll position on the same screen. */
let shown = '';
function render() {
  if (!active) return;
  const screen = `${tab} ${color} ${session?.state} ${here().join(' ')}`;
  share();
  // Stockfish may answer while a note is being written.
  const draft = document.querySelector<HTMLTextAreaElement>('#note');
  const typed = draft && { text: draft.value, from: draft.selectionStart, to: draft.selectionEnd, focused: draft === document.activeElement };
  const scrolled = document.querySelector('#panel .openings')?.scrollTop ?? 0;
  const due = dueCount();
  $('#panel').innerHTML = `
    <header><div class="seg" role="group" aria-label="Your colour">${(['w', 'b'] as const).map((c) => `<button data-op="color ${c}" aria-pressed="${c === color}">${c === 'w' ? 'White' : 'Black'}</button>`).join('')}</div>
      <nav>${([['build', 'Repertoire'], ['practise', 'Practise'], ['games', 'Games']] as const).map(([t, label]) => `<button data-op="tab ${t}" aria-pressed="${t === tab}">${label}${t === 'practise' && due ? ` <span class="count" title="${plural(due, 'move')} to review">${due}</span>` : ''}</button>`).join('')}</nav></header>
    <div class="body openings">${problem ? `<p class="error">${problem}</p>` : ''}${session?.kind === 'build' ? guideHtml() : session ? sessionHtml() : tab === 'build' ? buildHtml() : tab === 'practise' ? practiseHtml() : gamesHtml()}</div>
    ${tab === 'build' && !session ? `<footer>
      <button data-op="go start" aria-label="First move" title="First move (↑)">⏮</button><button data-op="go prev" aria-label="Previous move" title="Previous move (←)">◀</button>
      <button data-op="go next" aria-label="Next move" title="Next move (→)">▶</button><button data-op="go end" aria-label="Last move" title="Last move (↓)">⏭</button></footer>` : ''}`;
  const note = document.querySelector<HTMLTextAreaElement>('#note');
  if (note && typed) { note.value = typed.text; if (typed.focused) { note.focus(); note.setSelectionRange(typed.from, typed.to); } }
  if (screen === shown) $('#panel .openings').scrollTop = scrolled;
  shown = screen;
  renderBoard();
  // While the user is trying a move, Stockfish already looks, but says nothing.
  if (hints() || session?.state === 'guess') void think();
}

function renderBoard() {
  const c = new Chess(fen());
  const turn = c.turn() === 'w' ? 'white' : 'black';
  const asking = !!session && ['ask', 'show', 'guess'].includes(session.state);
  const exploring = tab === 'build' && !session;
  const free = exploring || asking;
  const shapes: DrawShape[] = [];
  const card = mine() ? answer(cards(), fen()) : undefined;
  if (card && (exploring || (asking && session!.state === 'show'))) shapes.push({ orig: card.move.slice(0, 2) as Key, dest: card.move.slice(2, 4) as Key, brush: 'green' });
  const last = at ? line[at - 1] : undefined;
  host.ground.set({
    fen: c.fen(), orientation: color === 'w' ? 'white' : 'black', turnColor: turn, check: c.isCheck(),
    movable: { color: free ? turn : undefined, dests: free ? legalDests(c) : new Map() },
    highlight: { custom: new Map(last ? [[last.from, 'hl'], [last.to, 'hl']] : []) },
    drawable: { autoShapes: shapes },
  });
  const e = hints() ? evals.get(c.fen()) : undefined;
  host.setEvalBar(e ? ep(e, c.turn(), 'w') : 0.5, e ? formatScore(e, c.turn()) : '');
}

const bandHtml = () => `<label>Opponents rated <select data-op="band">${BANDS.map((b, i) => option(String(i), b, String(band))).join('')}</select></label>`;

/** Your options in this position: what people play and what Stockfish likes. */
function movesHtml() {
  const { games, moves } = movesPlayed(stats ?? {}, fen());
  const card = answer(cards(), fen());
  const list = moves.slice(0, 8);
  // The saved move is always listed, even if hardly anyone plays it.
  if (card && !list.some((m) => m.uci === card.move)) list.push(moves.find((m) => m.uci === card.move) ?? { uci: card.move, games: 0, share: 0, white: NaN });
  const rows = list.map((m) => {
    const mv = play(new Chess(fen()), m.uci);
    if (!mv) return '';
    return `<tr><td><button data-op="play ${m.uci}">${esc(mv.san)}</button></td><td><i class="bar" style="width:${Math.max(2, m.share * 90)}px"></i>${often(m.share)}</td><td>${Number.isNaN(m.white) ? '' : `${Math.round(100 * (color === 'w' ? m.white : 1 - m.white))}%`}${card?.move === m.uci ? ' <span class="ok">✓</span>' : ''}</td></tr>`;
  }).join('');
  const e = evals.get(fen());
  const engine = e ? e.lines.map((l) => { const mv = play(new Chess(fen()), l.pv[0]); return mv ? `<button data-op="play ${l.pv[0]}">${esc(mv.san)} <b>${formatLine(l)}</b></button>` : ''; }).join('') : '<span class="dim">thinking…</span>';
  return `${rows ? `<table class="moves-table"><thead><tr><th>Popular moves</th><th>How often</th><th>You score</th></tr></thead><tbody>${rows}</tbody></table>` : ''}
    ${stats && !games ? '<p class="dim">Too few games reach this position for statistics. You can still play any move on the board.</p>' : ''}
    <div class="engine"><span class="dim">Stockfish likes</span>${engine}</div>`;
}
const often = (share: number) => (share ? `${Math.round(share * 100) || '<1'}%` : 'rare');

/** The opponent's moves after `moves`, each with your answer and how well you know what follows. */
function repliesHtml(moves: Move[]) {
  const from = moves.at(-1)?.after ?? START;
  const before = moves.map((m) => m.lan);
  const { games, moves: played } = movesPlayed(stats ?? {}, from);
  const all = new Map(played.slice(0, 8).map((m) => [m.uci, m.share]));
  for (const m of new Chess(from).moves({ verbose: true })) if (answer(cards(), m.after) && !all.has(m.lan)) all.set(m.lan, played.find((x) => x.uci === m.lan)?.share ?? 0);
  const rows = [...all].map(([uci, share]) => {
    const m = play(new Chess(from), uci);
    if (!m) return '';
    const path = [...before, uci];
    const reply = answer(cards(), m.after);
    const due = reply ? dueCount(path) : 0;
    const lines = reply ? saved(path).lines.length : 0;
    const status = !reply ? '<span class="todo">No answer yet</span>'
      : `<span class="ok">You play ${esc(play(new Chess(m.after), reply.move)?.san ?? '')}</span>${lines > 1 ? ` · ${lines} lines` : ''}${stats && share ? ` · ${depth(known(path))} deep` : ''}${due ? ` · ${due} due` : ''}`;
    return `<button class="game reply" data-op="line ${path.join(',')}"><span><b>${number(moves.length) || `${(moves.length + 1) / 2}…`} ${esc(m.san)}</b> ${esc(names[keyOf(m.after)]?.slice(4) ?? '')}</span><span>${often(share)}</span><small>${status}</small><i style="width:${share * 100}%"></i></button>`;
  }).join('');
  return `<div class="replies"><b>${moves.length ? `They answer ${esc(moves.at(-1)!.san)} with` : 'They start with'}</b>${rows || '<p class="dim">Too few games reach this position for statistics. You can still play their move on the board and save your answer.</p>'}</div>${stats && !games && rows ? '<p class="dim">Too few games reach this position for statistics.</p>' : ''}`;
}

const SHOWN = 40;
function linesHtml(lines: string[][]) {
  if (!lines.length) return '';
  const row = (l: string[]) => {
    const moves = sans(l);
    const from = moves.slice(at);
    const text = from.map((m, i) => `${number(at + i) || (i ? '' : `${(at + 1) / 2}…`)}${number(at + i) || !i ? ' ' : ''}${m.san}`).join(' ');
    return `<button class="game" data-op="line ${l.join(',')}"><b>${esc(openingOf(moves) || 'Unnamed opening')}</b><small>${esc(text)}</small></button>`;
  };
  if (lines.length > 5 && !listing) return `<div class="saved"><button data-op="lines">Show all ${lines.length} lines${at ? ' from here' : ''}</button></div>`;
  return `<div class="saved"><b>${at ? `${plural(lines.length, 'saved line')} from here` : `Your ${colorName()} repertoire · ${plural(lines.length, 'line')}`}</b>
    ${lines.slice(0, SHOWN).map(row).join('')}${lines.length > SHOWN ? `<small>${lines.length - SHOWN} more. Play a move to see fewer lines.</small>` : ''}</div>`;
}

/** In words, how good a move is. */
function verdict(m: Move): string {
  const loss = lossOf(m);
  return loss === undefined ? `${m.san} it is`
    : evals.get(m.before)?.lines[0]?.pv[0] === m.lan ? `${m.san} is Stockfish’s top choice`
    : loss <= 0.02 ? `${m.san} is about as good as the top choice`
    : loss <= GOOD ? `${m.san} is a good move`
    : loss <= 0.1 ? `${m.san} is playable, but there is better`
    : `${m.san} is a ${loss <= 0.2 ? 'mistake' : 'blunder'} here`;
}

/** What Stockfish thinks of the tried move next to its own favourites. Every row can be saved. */
function checkHtml(s: Session) {
  const m = line[at - 1];
  const best = evals.get(m.before);
  const options = (best?.lines ?? []).map((l) => ({ uci: l.pv[0], line: l as Line | undefined }));
  if (!options.some((o) => o.uci === m.lan)) options.push({ uci: m.lan, line: s.judged ? evals.get(m.after)?.lines[0] : undefined });
  const worth = (l?: Line) => (l ? lineEp(l, color) : -1);
  options.sort((a, b) => worth(b.line) - worth(a.line));
  const sanOf = (uci: string) => play(new Chess(m.before), uci)?.san ?? uci;
  // The tried move is the natural one to keep, unless it's clearly weaker.
  const weak = (lossOf(m) ?? 0) > GOOD;
  const { moves } = movesPlayed(stats ?? {}, m.before);
  const rows = !s.judged ? '' : options.map((o) => {
    const st = moves.find((x) => x.uci === o.uci);
    return `<tr><td><button data-op="pick ${o.uci}">${esc(sanOf(o.uci))}</button></td><td>${o.line ? formatLine(o.line) : '–'}</td><td>${often(st?.share ?? 0)}</td><td>${st ? `${Math.round(100 * (color === 'w' ? st.white : 1 - st.white))}%` : '–'}</td><td>${o.uci === m.lan ? '<span class="dim">You</span>' : ''}</td></tr>`;
  }).join('');
  const keep = weak ? `<button class="primary" data-op="pick ${options[0].uci}">Save ${esc(sanOf(options[0].uci))} instead</button><button data-op="pick ${m.lan}">Keep ${esc(m.san)}</button>` : `<button class="primary" data-op="pick ${m.lan}">Keep ${esc(m.san)}</button>`;
  return `<div class="bubble"><h2>${esc(s.judged ? verdict(m) : `Checking ${m.san}…`)}</h2><div class="row">${s.judged ? keep : ''}<button data-op="again">Try another</button>${STOP}</div></div>
    ${rows ? `<table class="moves-table"><thead><tr><th>Save</th><th>Stockfish</th><th>Played</th><th>You score</th><th></th></tr></thead><tbody>${rows}</tbody></table><small>Point at a move to see it on the board. Stockfish’s numbers are from White’s side: ${color === 'w' ? 'higher is better for you' : 'lower is better for you'}.</small>` : ''}`;
}

const STOP = '<button data-op="finish">Stop</button>';
const undoButton = (s: Session) => { const u = s.undo.at(-1); return u && line[u.at] ? `<button data-op="undo">Undo ${esc(line[u.at].san)}</button>` : ''; };
const box = (title: string, text: string, buttons: string, cls = '') => `<div class="bubble ${cls}"><h2>${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ''}<div class="row">${buttons}</div></div>`;
const lineHtml = () => `<div><p>${esc(lineText(line.slice(0, at)))}</p><p class="dim">${esc(openingAt())}</p></div>`;
const quickHtml = () => `<label class="check"><input type="checkbox" data-op="quick" ${quick ? 'checked' : ''} /> Save good moves without asking</label>`;
const depth = (n: number) => plural(Number(n.toFixed(1)), 'move');

/** A position without a saved answer: the user tries a move before seeing any help. */
function guessHtml(s: Session, title: string, more: string) {
  return `${s.said ? `<div class="row"><span class="ok">${esc(s.said)}</span>${undoButton(s)}</div>` : ''}
    ${box(title, s.ideas ? 'Here is what others play and what Stockfish likes. Pick one, or play your own.' : 'What would you play? Try a move on the board, then you’ll see what Stockfish thinks.', `${s.ideas ? '' : '<button data-op="ideas">Show me ideas</button>'}${more}${STOP}`)}
    ${s.ideas ? movesHtml() : ''}`;
}

/** Guided building: the program plays the opponent, five moves per line. */
function guideHtml() {
  const s = session!;
  const last = at ? line[at - 1] : undefined;
  const left = gapsAt(s.level, root).filter((g) => !s.skipped.has(keyOf(g.fen))).length;
  const rarer = LEVELS.findIndex((_, i) => i > s.level && gapsAt(i, root).some((g) => !s.skipped.has(keyOf(g.fen))));
  const now = known();
  const gained = now.toFixed(1) !== s.before.toFixed(1) && s.before ? `, up from ${s.before.toFixed(1)}` : '';
  const main = s.state === 'check' ? checkHtml(s)
    : s.state === 'guess' ? guessHtml(s, last ? `${color === 'w' ? 'Black' : 'White'} played ${last.san}` : 'You start', '<button data-op="skip">Skip</button>')
    : s.state === 'done' ? box('Your repertoire is filled out', `You have an answer to all the ${s.level ? 'fairly ' : ''}common moves${root.length ? ' from here' : ''}${s.skipped.size ? ', except the ones you skipped' : ''}.${rarer > 0 ? ' You can go on with rarer ones.' : ''}`, `${rarer > 0 ? `<button class="primary" data-op="rarer ${rarer}">Add rarer moves</button>` : ''}${STOP}`)
    : s.state === 'end' ? box(s.count ? 'Line saved' : 'Nothing to add here', `In an average game you now know your first ${depth(now)}${gained}. ${left ? 'Next up is a different line.' : 'That was the last common one.'}`, `<button class="primary" data-op="nextbuild">${left ? 'Next line' : 'Go on'}</button>${s.count ? '<button data-op="recall">Play it from memory</button>' : ''}${undoButton(s)}${STOP}`)
    : box(last && last.color === color ? `${last.san} saved` : 'One moment…', '', undoButton(s) + STOP);
  return `${main}
    ${lineHtml()}
    ${s.state === 'done' ? '' : `<div><p class="dim">Move ${Math.min(LINE, s.count + (s.state === 'guess' || s.state === 'check' ? 1 : 0))} of ${LINE} in this line</p><progress max="${LINE}" value="${s.count}" aria-label="Moves in this line"></progress></div>`}
    <p class="dim">${s.added > 0 ? `${plural(s.added, 'move')} added` : ''}${s.added > 0 && left ? ` · ${plural(left, 'common position')} left to answer` : ''}</p>
    <div class="settings plain">${quickHtml()}</div>`;
}

/** Your note on a saved move, shown when you forget it. */
function noteHtml(card: Card) {
  if (noting) return `<form id="note-form"><label for="note">Why this move?</label><textarea id="note" rows="3" maxlength="${NOTE_LENGTH}">${esc(card.note ?? '')}</textarea><div class="row"><button class="primary">Save note</button><button type="button" data-op="note">Cancel</button></div></form>`;
  return card.note ? `<p class="note">${esc(card.note)}</p>` : '';
}

const IMPORT = '<label class="file">Import PGN<input type="file" data-op="import" accept=".pgn,.txt" /></label>';

function buildHtml() {
  const card = mine() ? answer(cards(), fen()) : undefined;
  const unsaved = line.slice(0, at).filter((m) => m.color === color && answer(cards(), m.before)?.move !== m.lan);
  const noteOf = card ?? (at && !mine() ? answer(cards(), line[at - 1].before) : undefined);
  const noteButton = noting || unsaved.length ? '' : `<button data-op="note">${noteOf?.note ? 'Edit note' : 'Note'}</button>`;
  const replaced = unsaved.map((m) => [answer(cards(), m.before)?.move, m] as const).filter(([old]) => old).map(([old, m]) => `${play(new Chess(m.before), old!)?.san} with ${m.san}`);
  const prior = at && !mine() ? line[at - 1] : undefined;
  const { lines } = unsaved.length ? { lines: [] } : saved(line.slice(0, at).map((m) => m.lan));
  const intro = !at && !saved().lines.length;
  const level = !at && !intro ? levelFor([]) : -1;
  const left = level < 0 ? 0 : gapsAt(level, []).length;
  const home = !at && !intro;
  const due = intro || unsaved.length ? 0 : dueCount(here());
  // On your own turn, the interesting part is what they do after your saved move.
  const next = card ? play(new Chess(fen()), card.move) : undefined;
  const total = home ? known() : 0;
  return `
    ${intro ? `<div class="bubble"><h2>Build your ${colorName()} repertoire</h2><p>The program plays ${color === 'w' ? 'Black' : 'White'}. You try a move first, then see what Stockfish thinks and choose which move to save. After ${LINE} moves it goes on to a different line.</p><div class="row"><button class="primary" data-op="build" ${stats ? '' : 'disabled'}>Start building</button></div>${quickHtml()}</div><div class="bubble"><h2>Already have moves you play?</h2><p>Start from your own chess.com games, or from a PGN file made elsewhere.</p><div class="row"><button data-op="tab games">Use my games</button>${IMPORT}</div></div><small>You can also play moves for both sides on the board and save them yourself.</small>`
      : line.length ? `<div class="crumbs"><button data-op="to 0">Start</button>${line.map((m, i) => `<button data-op="to ${i + 1}" aria-current="${i + 1 === at}">${number(i)}${esc(m.san)}</button>`).join('')}<div class="dim">${esc(openingAt())}</div></div>` : ''}
    ${imported ? `<div class="row"><span class="ok" role="status">${esc(imported)}</span>${undoImport ? '<button data-op="unimport">Undo import</button>' : ''}</div>` : ''}
    ${home && total ? `<p>In an average game you know your first <b>${depth(total)}</b>.${left ? ` ${plural(left, 'common position')} left to answer.` : ''}</p>` : ''}
    ${unsaved.length ? `<div class="row"><button class="primary" data-op="save">Save ${unsaved.length === 1 ? `${esc(unsaved[0].san)} as my move` : `my ${unsaved.length} moves`}</button></div>${replaced.length ? `<small>This replaces ${esc(replaced.join(', '))}.</small>` : ''}`
      : prior ? `<div class="row"><span class="ok">✓ ${esc(prior.san)} is saved as your move</span>${noteButton}<button data-op="remove">Remove</button></div>` : ''}
    ${card ? `<div class="row"><span>You play</span><button data-op="play ${card.move}">${esc(next?.san ?? '')}</button><button data-op="change" aria-expanded="${changing}">Change</button>${noteButton}<button data-op="remove">Remove</button></div>` : ''}
    ${noteOf && !unsaved.length ? noteHtml(noteOf) : ''}
    ${unsaved.length || intro ? '' : `<div class="row"><button ${at ? '' : 'class="primary"'} data-op="build" ${stats ? '' : 'disabled'}>${at ? 'Build from here' : 'Keep building'}</button>${due ? `<button data-op="review">Review ${due}</button>` : ''}${lines.length ? `<button data-op="practise">Practise</button>` : ''}</div>`}
    ${intro || new Chess(fen()).isGameOver() ? '' : !mine() ? repliesHtml(line.slice(0, at)) : card && !changing ? (next && !new Chess(next.after).isGameOver() ? repliesHtml([...line.slice(0, at), next]) : '') : movesHtml()}
    ${linesHtml(lines)}
    ${home ? `<div class="row small">${IMPORT}<button data-op="export">Export PGN</button></div>` : ''}
    <div class="settings plain">${bandHtml()}</div>`;
}

/** Choosing how to practise. */
function practiseHtml() {
  const t = saved(root);
  if (!t.spots.length) return `<div class="bubble"><h2>Nothing to practise yet</h2><p>Save some moves for ${colorName()} first.</p><button class="primary" data-op="tab build">Build your repertoire</button></div>`;
  const where = sans(root);
  const due = t.spots.filter(isDue).length;
  const next = Math.min(...t.spots.map((p) => answer(cards(), p.fen)!.due));
  const days = Math.ceil((next - Date.now()) / 86_400_000);
  return `${root.length ? `<div class="row"><span>Only <b>${esc(openingOf(where) || lineText(where))}</b> <small>${esc(lineText(where))}</small></span><button data-op="all">Practise everything</button></div>` : ''}
    <div class="bubble"><h2>Review</h2><p>${due ? 'Plays through your lines, but only the parts you haven’t learned yet or are about to forget.' : `You’re up to date. The next move is due ${days <= 1 ? 'within a day' : `in ${days} days`}.`}</p>
      ${due ? `<div class="row"><button class="primary" data-op="review">Review</button><span class="dim">${plural(due, 'move')}</span></div>` : ''}</div>
    <div class="bubble"><h2>Play the bot</h2><p>It plays a random line against you, and you answer with your saved moves.</p>
      <label class="check"><input type="checkbox" data-op="bot" ${anything ? 'checked' : ''} /> Also play moves I have no answer to, so I can add one</label>
      <div class="row"><button ${due ? '' : 'class="primary"'} data-op="start bot">Play</button><span class="dim">${plural(t.lines.length, 'line')}</span></div></div>
    <div class="bubble"><h2>Random positions</h2><p>You get a position from your repertoire and play your move.</p>
      <div class="row"><button data-op="start positions">Start</button><span class="dim">${plural(t.spots.length, 'position')}</span></div></div>
    <div class="settings plain">${bandHtml()}</div>`;
}

/** Reviewing, random positions or the bot. */
function sessionHtml() {
  const s = session!;
  const last = at ? line[at - 1] : undefined;
  const card = answer(cards(), fen());
  const best = play(new Chess(fen()), card?.move ?? '')?.san;
  const theirs = last ? `${s.kind === 'bot' ? 'The bot' : 'They'} played ${last.san}` : 'You start';
  const skip = s.kind === 'bot' ? '<button data-op="next">New line</button>' : '';
  const over = new Chess(fen()).isGameOver();
  const score = s.asked ? `You remembered ${s.right} of ${s.asked} straight away.` : '';
  const main = s.state === 'check' ? checkHtml(s)
    : s.state === 'guess' ? guessHtml(s, `${theirs}${last ? ', and you have no answer yet' : ''}`, skip)
    : s.state === 'ask' ? box(theirs, 'What do you play?', `<button data-op="reveal">Show me</button>${skip}${STOP}`)
    : s.state === 'show' ? box(`Your move here is ${best}`, `${s.wrong ? `You played ${s.wrong}. ` : ''}Play ${best} on the board to go on.`, skip + STOP, 'show')
    : s.state === 'right' ? box('Correct', `${last?.san} is your move.`, skip + STOP, 'right')
    : s.state === 'wait' || s.state === 'done' ? box(s.said || 'The bot is thinking…', '', undoButton(s) + skip + STOP)
    : s.kind === 'positions' ? box('You’ve been through them all', score, `<button class="primary" data-op="start positions">Go again</button>${STOP}`)
    : s.kind === 'review' ? box(s.resume ? 'You know this line' : 'All reviewed', `${score}${s.resume ? '' : ' Moves you know well come back less and less often.'}`, s.resume ? `<button class="primary" data-op="resume">Next line</button>${STOP}` : `<button class="primary" data-op="start bot">Play the bot</button>${STOP}`)
    : box(over ? 'The game is over' : 'End of the line', over ? '' : s.free ? 'The bot has no more moves here.' : `Your saved moves stop here.${s.pool.length ? '' : ' You’ve now played every line.'}`, `<button class="primary" data-op="next">${s.pool.length ? 'Next line' : 'Go again'}</button>${over || s.free ? '' : '<button data-op="further">Keep playing</button>'}${undoButton(s)}${STOP}`);
  const left = s.kind === 'positions' ? s.queue.length : s.kind === 'review' && !s.resume ? dueCount(root) : 0;
  return `${main}
    ${s.state === 'show' && card?.note ? `<p class="note">${esc(card.note)}</p>` : ''}
    ${s.asked && s.state !== 'end' ? `<p class="dim">${s.right} of ${s.asked} right${left ? ` · ${left} left` : ''}</p>` : ''}
    ${lineHtml()}
    ${s.added > 0 ? `<p class="dim">${plural(s.added, 'move')} added</p>` : ''}`;
}

function gamesHtml() {
  const c = checked;
  const differs = c?.list.filter((g) => g.differs).length ?? 0;
  const row = (g: Checked, i: number) => `<button class="game" data-op="open ${i}"><span><b>${esc(g.title)}</b></span><span class="${g.differs ? 'todo' : 'dim'}">${g.differs ? 'Different' : 'New'}</span><small>${esc(g.text)}</small><small>${esc(g.detail)}</small></button>`;
  return `<form id="games-form"><label for="games-user">See where your chess.com games left your repertoire</label>
      <div class="row"><input id="games-user" autocomplete="off" spellcheck="false" placeholder="chess.com username" value="${esc(localStorage.getItem('user') ?? '')}" /><button class="primary" ${checking || adopting ? 'disabled' : ''}>${checking ? 'Checking…' : 'Check'}</button></div></form>
    <p class="error" role="alert"></p>
    ${adopting ? `<div class="bubble"><h2>One moment…</h2><p role="status">${esc(adopting)}</p></div>` : adopted ? `<div class="bubble"><h2>Done</h2><p role="status">${esc(adopted)}</p><div class="row"><button class="primary" data-op="tab build">See my repertoire</button></div></div>`
      : c?.usual ? `<div class="bubble"><h2>Save what you already play</h2><p>There ${c.usual === 1 ? 'is a position' : `are ${c.usual} positions`} without a saved answer where you usually play the same move. Stockfish checks each one, and only sound moves are saved.</p><div class="row"><button class="primary" data-op="adopt">Save my usual moves</button></div></div>` : ''}
    ${c ? `<p>${c.games ? `Checked your last ${plural(c.games, 'game')}. ${c.list.length ? `You played something other than your saved move in <b>${differs}</b>, and met something new in <b>${c.list.length - differs}</b>.` : saved().lines.length || Object.keys(repertoire()[color === 'w' ? 'b' : 'w']).length ? 'None of them left a line you have saved.' : ''}` : 'No standard games found.'}</p>
    ${c.list.map((g, i) => [g, i] as const).sort((a, b) => Number(b[0].differs) - Number(a[0].differs)).map(([g, i]) => row(g, i)).join('')}` : ''}`;
}

// ---------- events ----------
function act(op: string, arg: string) {
  if (op !== 'note') noting = false;
  if (op !== 'export') imported = '';
  if (op === 'color') choose(arg as Color);
  else if (op === 'tab') {
    tab = arg as typeof tab;
    session = undefined;
    root = [];
    if (tab === 'practise') { line = []; at = 0; }
  } else if (op === 'go') { changing = false; at = arg === 'start' ? 0 : arg === 'end' ? line.length : Math.max(0, Math.min(line.length, at + (arg === 'next' ? 1 : -1))); }
  else if (op === 'to') { changing = false; at = Number(arg); }
  else if (op === 'play') { const m = play(new Chess(fen()), arg)!; return session ? attempt(m) : playMove(m); }
  else if (op === 'line') setLine(arg.split(','));
  else if (op === 'change') changing = !changing;
  else if (op === 'save') return change(() => saveLine(cards(), color, line.slice(0, at)));
  else if (op === 'remove') {
    const back = mine() ? 0 : 1;
    const m = back ? line[at - 1] : play(new Chess(fen()), answer(cards(), fen())!.move)!;
    const { lines } = saved(line.slice(0, at - back).map((x) => x.lan));
    if (lines.length > 1 && !confirm(`Remove ${m.san}? The ${lines.length} lines after it go too. They come back if you save ${m.san} again.`)) return;
    at -= back;
    line = line.slice(0, at);
    return change(() => removeAnswer(cards(), m.before));
  } else if (op === 'practise') { root = here(); tab = 'practise'; }
  else if (op === 'all') { root = []; setLine(root); }
  else if (op === 'start') { if (arg === 'bot') { begin('bot'); return nextLine(); } return startPositions(); }
  else if (op === 'next') return nextLine();
  else if (op === 'review') { if (tab === 'build') root = here(); return startReview(); }
  else if (op === 'recall') { const building = session!; root = []; startReview([here()]); session!.resume = building; return render(); }
  else if (op === 'resume') { session = session!.resume!; root = session.root; return nextBuild(); }
  else if (op === 'ideas') session!.ideas = true;
  else if (op === 'undo') return undo();
  else if (op === 'note') noting = !noting;
  else if (op === 'unimport') return change(() => undoImport?.());
  else if (op === 'lines') listing = true;
  else if (op === 'export') return download();
  else if (op === 'adopt') {
    adopting = 'Starting Stockfish…';
    let error = '';
    void adopt().catch((e: Error) => { error = e.message; }).then(() => { adopting = ''; render(); if (error && active && tab === 'games') $('#panel .body [role=alert]').textContent = error; });
  }
  else if (op === 'further') { session!.free = true; return void botTurn(); }
  else if (op === 'reveal') return reveal();
  else if (op === 'build') { root = here(); return startBuilding(); }
  else if (op === 'nextbuild') return nextBuild();
  else if (op === 'rarer') { session!.level = Number(arg); return nextBuild(); }
  else if (op === 'skip') { session!.skipped.add(keyOf(fen())); return nextBuild(); }
  else if (op === 'pick') return pick(arg);
  else if (op === 'again') { at--; line = line.slice(0, at); return guess(); }
  else if (op === 'finish') { session = undefined; setLine(root); if (tab === 'build') root = []; }
  else if (op === 'open') {
    const g = checked!.list[Number(arg)];
    choose(g.color);
    tab = 'build';
    line = g.moves.slice(0, g.ply);
    at = line.length;
  }
  render();
}

function download() {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([toPgn(cards(), color)], { type: 'application/x-chess-pgn' }));
  a.download = `${colorName().toLowerCase()}-repertoire.pgn`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importFile(file: File) {
  const text = await file.text();
  // Files made here say whose repertoire they hold.
  const side = /^\s*\[Orientation "(White|Black)"\]/im.exec(text)?.[1].toLowerCase();
  if (side && side !== colorName().toLowerCase()) choose(side === 'white' ? 'w' : 'b');
  const old = { ...cards() };
  const next: Repertoire = { w: { ...repertoire().w }, b: { ...repertoire().b } };
  const { added, kept, unreadable } = importPgn(next[color], color, text);
  const first = kept[0];
  imported = `${added ? `${plural(added, `${colorName()} move`)} added.` : `Nothing new for ${colorName()} in that file.`}${
    first ? ` In ${plural(kept.length, 'position')} the file plays something else than you do, and yours was kept: for example ${first.yours} instead of ${first.file.san} on move ${first.file.before.split(' ')[5]}.` : ''}${
    unreadable ? ` ${plural(unreadable, 'move')} could not be read.` : ''}`;
  undoImport = added ? () => {
    for (const [k, card] of Object.entries(next[color])) if (card !== old[k] && cards()[k] === card) { if (old[k]?.move) cards()[k] = { ...old[k], t: Date.now() }; else removeAnswer(cards(), k); }
  } : undefined;
  if (added) setRepertoire(next); else render();
}

/** Shows a move on the board while the mouse is on its button. */
let previewing = false;
function preview(b: HTMLElement): boolean {
  const [op, uci] = b.dataset.op!.split(' ');
  const m = op === 'pick' && line[at - 1] ? play(new Chess(line[at - 1].before), uci) : op === 'play' ? play(new Chess(fen()), uci) : undefined;
  if (!m) return false;
  host.ground.set({ fen: m.after, highlight: { custom: new Map([[m.from, 'hl'], [m.to, 'hl']]) }, drawable: { autoShapes: [] } });
  return true;
}

export const openings = {
  init(h: Host) {
    host = h;
    onChange(() => { version++; memo.clear(); gapMemo.clear(); knownMemo.clear(); render(); });
    document.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLElement>('button[data-op]');
      if (active && b) { const [op, arg = ''] = b.dataset.op!.split(' '); act(op, arg); }
    });
    for (const type of ['mouseover', 'mouseout'] as const) {
      document.addEventListener(type, (e) => {
        const b = active ? (e.target as Element).closest<HTMLElement>('#panel button[data-op]') : null;
        if (b && type === 'mouseover') previewing = preview(b);
        else if (b && previewing) { previewing = false; renderBoard(); }
      });
    }
    // Space or Enter does the obvious next thing, so a hand can stay on the mouse.
    document.addEventListener('keydown', (e) => {
      if (!active || !session || ![' ', 'Enter'].includes(e.key) || e.repeat || e.metaKey || e.ctrlKey || e.altKey || (e.target as Element).matches('button, a, input, textarea, select')) return;
      const next = document.querySelector<HTMLElement>('#panel .bubble .primary');
      if (next) { e.preventDefault(); next.click(); }
    });
    document.addEventListener('change', (e) => {
      const t = e.target as HTMLSelectElement | HTMLInputElement;
      if (!active) return;
      if (t.dataset.op === 'band') {
        band = Number(t.value);
        localStorage.setItem('openings-band', t.value);
        void loadStats();
        render();
      } else if (t.dataset.op === 'bot') {
        anything = (t as HTMLInputElement).checked;
        localStorage.setItem('openings-bot', anything ? 'anything' : 'saved');
      } else if (t.dataset.op === 'quick') {
        quick = (t as HTMLInputElement).checked;
        localStorage.setItem('openings-quick', quick ? 'on' : 'off');
      } else if (t.dataset.op === 'import') {
        const file = (t as HTMLInputElement).files?.[0];
        if (file) void importFile(file);
      }
    });
    document.addEventListener('submit', async (e) => {
      const { id } = e.target as Element;
      if (id === 'note-form') {
        e.preventDefault();
        const key = keyOf(mine() ? fen() : line[at - 1].before);
        const { note: _, ...card } = cards()[key];
        const note = $<HTMLTextAreaElement>('#note').value.trim();
        noting = false;
        return change(() => { cards()[key] = { ...card, t: Date.now(), ...(note ? { note } : {}) }; });
      }
      if (id !== 'games-form') return;
      e.preventDefault();
      const user = $<HTMLInputElement>('#games-user').value.trim();
      if (!user || checking || adopting) return;
      localStorage.setItem('user', user);
      checking = true;
      render();
      let error = '';
      try { await checkGames(user); } catch (x) { error = (x as Error).message; }
      checking = false;
      if (!active || tab !== 'games') return;
      render();
      $('#panel .body [role=alert]').textContent = error;
    });
  },
  show() {
    active = true;
    session = undefined;
    void loadStats();
    void import('../data/openings.json').then((m) => { names = m.default as Record<string, string>; render(); });
    render();
  },
  hide() { if (session && tab === 'practise') setLine(root); active = false; session = undefined; stopEngine(); share(); },
  move(from: string, to: string) {
    const c = new Chess(fen());
    // The board can't ask which piece to promote to: a saved move decides, otherwise it's a queen.
    const known = answer(cards(), fen())?.move;
    const m = (session && known?.startsWith(from + to) ? play(c, known) : undefined) ?? play(c, from + to) ?? play(c, `${from}${to}q`);
    if (!m) return render();
    if (session) attempt(m); else playMove(m);
  },
  key(where: string) { if (tab === 'build' && !session && where !== 'flip') act('go', where); },
};
