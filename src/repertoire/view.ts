import type { Api } from '@lichess-org/chessground/api';
import type { DrawShape } from '@lichess-org/chessground/draw';
import type { Key } from '@lichess-org/chessground/types';
import { Chess, type Color, type Move } from 'chess.js';
import { HOSTED } from '../chesscom';
import { ChessComGames } from '../import';
import { browserTransport, EnginePool, loadNetwork, Opponent } from '../review/engine';
import { parseGame } from '../review/game';
import { play } from '../review/material';
import { ep, formatLine, formatScore, lineEp } from '../review/score';
import type { Line, PosEval } from '../review/types';
import { $, esc, legalDests, option } from '../ui/dom';
import { moveSound } from '../ui/sound';
import { booksOf, credit, dayStart, dueStretches, isDue, isNew, learnedOnly, learnedToday, lessons, levelOf, mixedUp, practised, STUBBORN, type Book, type Level, type Stretch } from './learn';
import { ABOUT_LENGTH, answer, bestDeparture, botMove, gaps, habits, keyOf, movesKnown, movesPlayed, nextHabit, nextReply, NAME_LENGTH, namedOf, NOTE_LENGTH, removeAnswer, saveLine, START, tree, type Card, type Cards, type Gap, type Named, type Spot, type Stats, type Tree } from './model';
import { importPgn, namedIn, replaceCards, toPgn } from './pgn';
import { onChange, repertoire, setRepertoire } from './store';

interface Host { ground: Api; setEvalBar(white: number, text: string): void; /** Opens a game on the Review page. */ review(pgn: string): void }
let host: Host;
let active = false;

/** The number of a rating range is its file in public/book/. */
const BANDS = ['Below 800', '800–1200', '1200–1600', '1600–2000', 'Above 2000', '1800–2200'];
const BAND_ORDER = [0, 1, 2, 3, 5, 4];
// ---------- state ----------
let tab: 'build' | 'practise' | 'games' = 'build';
let color: Color = localStorage.getItem('openings-color') === 'b' ? 'b' : 'w';
let band = BANDS[Number(localStorage.getItem('openings-band') ?? 1)] ? Number(localStorage.getItem('openings-band') ?? 1) : 1;
/** The named repertoire open for each colour, or none for the main one. */
const book: Record<Color, string> = { w: localStorage.getItem('openings-book-w') ?? '', b: localStorage.getItem('openings-book-b') ?? '' };
/** Whether the bot may also play common moves without a saved answer. */
let anything = localStorage.getItem('openings-bot') === 'anything';
/** While building: save a move that is good enough straight away, without asking. */
let quick = localStorage.getItem('openings-quick') === 'on';
/** How many new moves to learn a day. */
const PACES = [5, 10, 15, 20];
let pace = PACES.find((n) => n === Number(localStorage.getItem('openings-new'))) ?? 10;
/** How strong the bot is in a whole game, as about a chess.com rating, with what Stockfish calls it. */
const RIVALS: Record<string, number> = { 1300: 1320, 1500: 1500, 1700: 1700, 1900: 1900 };
let strength = RIVALS[localStorage.getItem('openings-strength') ?? ''] ? localStorage.getItem('openings-strength')! : '1500';
/** The line to play into in a whole game, or empty to have one picked. */
let into = '';
/** Where practice or building starts: the moves to one part of the repertoire, or none for all of it. */
let root: string[] = [];
/** Naming a new repertoire, or changing the open one. */
let editing: '' | 'new' | 'edit' = '';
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
/** The named repertoire that is open, if it isn't the main one. */
const open = (): Named | undefined => { const n = repertoire().named[book[color]]; return n && !n.gone && n.color === color ? n : undefined; };
const cards = () => open()?.cards ?? repertoire()[color];
/** The moves the open repertoire starts after. */
const start = () => open()?.start ?? [];
const here = () => line.slice(0, at).map((m) => m.lan);
const within = (part: string[], whole: string[]) => part.every((uci, i) => uci === whole[i]);
/** Where building and practising from this position begins: not before the start of the open repertoire. */
const from = () => { const h = here(); return h.length < start().length && within(h, start()) ? start() : h; };
const mine = () => fen().split(' ')[1] === color;

const memo = new Map<string, Tree>();
/** The saved lines of any repertoire, from its start or from a position onwards. */
function treeOf(b: Book, from = b.start): Tree {
  const key = `${b.color}${b.id} ${from.join(' ')}`;
  let t = memo.get(key);
  if (!t) memo.set(key, (t = tree(b.cards, b.color, from)));
  return t;
}
const current = (): Book => ({ color, id: open()?.id ?? '', cards: cards(), start: start() });
/** The saved lines of the open repertoire. */
const saved = (from = start()) => treeOf(current(), from);

const knownMemo = new Map<string, number>();
/** How many moves the user knows from a position on, in an average game. */
function known(from = start()): number {
  if (!stats) return 0;
  const key = `${color}${book[color]} ${band} ${from.join(' ')}`;
  let n = knownMemo.get(key);
  if (n === undefined) knownMemo.set(key, (n = movesKnown(cards(), color, stats, from)));
  return n;
}
const cardAt = (p: Spot) => answer(cards(), p.fen)!;
const dueCount = (from = start()) => saved(from).spots.filter((p) => isDue(cardAt(p))).length;
const newCount = (from = start()) => saved(from).spots.filter((p) => isNew(cardAt(p))).length;

/** Whether practice stays in one part of the open repertoire. */
const partial = () => root.length > start().length;
/** The repertoires that take part in today's practice: all of them, unless it stays in one part. */
const taking = (): Book[] => (partial() ? [{ ...current(), start: root }] : booksOf(repertoire()));
/** How many moves are due by then. One saved in several repertoires counts once. */
function dueBy(time: number): number {
  const out = new Set<string>();
  for (const b of taking()) for (const p of treeOf(b).spots) { const c = answer(b.cards, p.fen)!; if (isDue(c, time)) out.add(moveId(b.color, p.fen, c)); }
  return out.size;
}
const moveId = (c: Color, fen: string, card: Card) => `${c}${card.move} ${keyOf(fen)}`;
/** New moves still to learn today, from the open repertoire. */
const freshToday = () => Math.min(newCount(root), Math.max(0, pace - learnedToday(repertoire())));

/** How common a position must be to need an answer: first one in 25 games, then rarer and rarer. */
const LEVELS = [0.04, 0.02, 0.01, 0.005, 0.0025];
const gapMemo = new Map<string, Gap[]>();
function gapsAt(level: number, from: string[]): Gap[] {
  if (!stats) return [];
  const key = `${color}${book[color]} ${band} ${level} ${from.join(' ')}`;
  let g = gapMemo.get(key);
  if (!g) gapMemo.set(key, (g = gaps(cards(), color, stats, LEVELS[level], from)));
  return g;
}
/** The first level with something left to answer, or -1. */
const levelFor = (from: string[]) => LEVELS.findIndex((_, i) => gapsAt(i, from).length);

async function statsOf(b: number): Promise<Stats> {
  if (!loaded.has(b)) {
    const r = await fetch(`${import.meta.env.BASE_URL}book/${b}.json`);
    if (!r.ok) throw new Error();
    loaded.set(b, await r.json() as Stats);
  }
  return loaded.get(b)!;
}

async function loadStats() {
  const b = band;
  problem = '';
  if (!loaded.has(b)) {
    try { await statsOf(b); } catch { if (b === band) problem = 'Could not load the move statistics. Check your connection and reload the page.'; }
    if (b !== band) return;
  }
  if (stats === loaded.get(b)) return render();
  // Until now the numbers came from the range chosen before, if any.
  stats = loaded.get(b);
  gapMemo.clear();
  knownMemo.clear();
  if (session?.kind === 'build') {
    // What is common differs between levels, so look again at what is left. The move being tried stays.
    const level = levelFor(session.root);
    session.level = Math.max(0, level);
    session.before = known();
    if (session.state === 'done' && level >= 0) return nextBuild();
  }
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
    if (!job) running.set(at, (job = used.then((p) => p.analyse({ startFen: at, moves: [], turn: c.turn(), depth: 16, ...(session?.kind === 'game' ? { time: 1500 } : {}) }, true))));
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
/** The bot in a whole game. */
let rival: Promise<Opponent> | undefined;
function stopRival() {
  void rival?.then((o) => o.close(), () => {});
  rival = undefined;
}
function stopEngine() {
  stopRival();
  void pool?.then((p) => p.close(), () => {});
  pool = undefined;
  running.clear();
}

// ---------- practice and guided building ----------
interface Session {
  kind: 'learn' | 'positions' | 'bot' | 'build' | 'game';
  /**
   * ask: waiting for the saved move. show: the saved move is shown and has to be played. right: it was correct.
   * guess: no saved answer here, the user tries a move without help. check: how good it was, and which one to save.
   * play: past the saved lines, any move goes. slip: that move was a mistake.
   * wait: the program is choosing. end: this line or everything has been played. done: building, all is answered.
   */
  state: 'ask' | 'show' | 'right' | 'wait' | 'end' | 'guess' | 'check' | 'done' | 'play' | 'slip';
  asked: number;
  right: number;
  /** The wrong move just played, if any. */
  wrong: string;
  /** Positions still to come. */
  queue: Spot[];
  /** Learning: the parts of lines still to come, how many are done, the one being played, and the building to go back to. */
  steps: Step[];
  done: number;
  step?: Step;
  resume?: Session;
  /** Moves missed or shown for the first time, which still have to be remembered once without help. */
  missed: Set<string>;
  /** New moves so far, whether the move being asked is one, and the similar position a wrong move belongs to. */
  learned: number;
  fresh: boolean;
  mixed?: Spot;
  /** That position, to be asked too. */
  twin?: Step;
  /** A whole game: mistakes made after the saved line, and why it ended if it didn't end on the board. */
  slips: number;
  stopped: string;
  /** What was open when it started: learning visits other repertoires too. */
  home: { color: Color; w: string; b: string };
  /** The part of the repertoire it stays in, as in `root`. */
  root: string[];
  /** Lines the bot hasn't played yet, the one it is playing, and whether it now goes beyond saved lines. */
  pool: string[][];
  target: string[];
  free: boolean;
  /** Building: moves saved in this line and in total, how rare the positions get, lines the user skipped, and moves known before this line. */
  count: number;
  /** After how many moves the line ends, and whether the user asked to go on past that. */
  limit: number;
  going: boolean;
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
/** due: the moves in it that are due. new: also those never practised. again: those missed a moment ago. ask: all of them. */
interface Step extends Stretch { book: { color: Color; id: string }; kind: 'due' | 'new' | 'again' | 'ask' }
let session: Session | undefined;
/** Opens what was open before the session. */
const goHome = ({ home }: Session) => { color = home.color; book.w = home.w; book.b = home.b; };
/** Ends what is being practised or built. */
function leave() {
  if (session) goHome(session);
  session = undefined;
  stopRival();
}

function shuffle<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}
const begin = (kind: Session['kind']) => {
  session = {
    kind, state: 'wait', root, asked: 0, right: 0, wrong: '', queue: [], steps: [], done: 0, missed: new Set(), learned: 0, fresh: false, slips: 0, stopped: '', home: { color, ...book }, pool: [], target: [], free: false,
    count: 0, limit: LINE, going: false, added: 0, level: 0, skipped: new Set(), before: 0, judged: false, ideas: false, said: '', undo: [],
  };
  return session;
};

/** One colour at a time, so the board turns only once. Within it the openings are mixed: telling similar positions apart is half the work. */
const mix = (steps: Step[]) => [...shuffle(steps.filter((x) => x.book.color !== color)), ...shuffle(steps.filter((x) => x.book.color === color))];

/** Today's practice: what is due in every repertoire, then new moves from the open one. */
function startToday(extra = 0) {
  const s = begin('learn');
  const due = taking().flatMap((b) => dueStretches(b.cards, b.color, treeOf(b).lines, Date.now(), b.start.length).map((x): Step => ({ ...x, book: b, kind: 'due' })));
  const b = current();
  s.steps = [...mix(due), ...lessons(b.cards, color, stats ?? {}, root, extra || freshToday(), LINE).map((x): Step => ({ ...x, book: b, kind: 'new' }))];
  nextStep();
}

/** The line just built, from memory. */
function startLine(moves: string[], resume: Session) {
  const s = begin('learn');
  s.resume = resume;
  const step: Step = { line: moves, from: start().length, to: moves.length, book: current(), kind: 'new' };
  s.steps = [narrow(step) ?? { ...step, kind: 'ask' }];
  nextStep();
}

/** The part of a step that still needs practice: what is due may have been remembered in another line since. */
function narrow(x: Step): Step | undefined {
  const rep = repertoire();
  const saved = x.book.id ? rep.named[x.book.id]?.cards ?? {} : rep[x.book.color];
  const c = new Chess();
  const plies: number[] = [];
  x.line.slice(0, x.to).forEach((uci, ply) => {
    const card = ply >= x.from && c.turn() === x.book.color ? answer(saved, c.fen()) : undefined;
    if (card?.move === uci && (x.kind === 'ask' || (x.kind === 'again' ? session!.missed.has(moveId(x.book.color, c.fen(), card)) : isDue(card) || (x.kind === 'new' && isNew(card))))) plies.push(ply);
    play(c, uci);
  });
  return plies.length ? { ...x, from: plies[0], to: plies.at(-1)! + 1 } : undefined;
}

function nextStep() {
  const s = session!;
  s.step = undefined;
  while (s.steps.length && !s.step) { s.step = narrow(s.steps.shift()!); if (!s.step) s.done++; }
  if (!s.step) { goHome(s); if (!s.resume) setLine(root); s.state = 'end'; return render(); }
  color = s.step.book.color;
  book[color] = s.step.book.id;
  s.state = 'ask';
  arriveAt(s.step.line.slice(0, s.step.from));
  render();
}

/** What was missed or new comes back after something else, until it is remembered. A position it was mixed up with comes right after. */
function stepDone() {
  const s = session!;
  const step = s.step!;
  s.done++;
  const again = narrow({ ...step, kind: 'again' });
  if (again) s.steps.splice(2, 0, again, ...(s.twin ? [s.twin] : []));
  s.twin = undefined;
  nextStep();
}

/** The opponent's next move in the line being learned. */
function learnReply() {
  const s = session!;
  const { line: moves, to } = s.step!;
  const m = at < to ? play(new Chess(fen()), moves[at]) : undefined;
  if (!m || !answer(cards(), m.after)) return stepDone();
  push(m);
  s.state = 'ask';
  render();
}

/** The positions to be tested on: those already learned, or all of them if none are. */
function testable() {
  const { spots } = saved(root);
  const learned = spots.filter((p) => !isNew(cardAt(p)));
  return learned.length ? learned : spots;
}

/** Positions in random order, those due for practice first. */
function startPositions() {
  begin('positions').queue = shuffle(testable()).sort((a, b) => Number(isDue(cardAt(b))) - Number(isDue(cardAt(a))));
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
  s.limit = LINE;
  s.going = false;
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
  if (s.count >= s.limit || new Chess(here).isGameOver()) { s.state = 'end'; return render(); }
  s.state = 'wait';
  render();
  let uci = nextReply(cards(), stats ?? {}, here);
  // Too rare for statistics, or the common moves are all answered: Stockfish plays instead.
  if (!uci && (s.going || !movesPlayed(stats ?? {}, here).games)) uci = (await evaluate(here))?.lines[0]?.pv[0];
  if (!active || session !== s || s.state !== 'wait' || here !== fen()) return;
  const m = uci && play(new Chess(here), uci);
  const next = m && play(new Chess(m.after), answer(cards(), m.after)?.move ?? '');
  // On a saved line that nothing was added to yet, or that the user wants to go on with: follow it to its end.
  if (m && next && (!s.count || s.going) && at < 80) { push(m, false); push(next); return void programReply(); }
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
  s.wrong = '';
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

// ---------- a whole game ----------
/** The line that needs it most: the most common one with something new, else one with something due. */
function pickLine(): string[] {
  const { lines } = saved(root);
  const next = lessons(cards(), color, stats ?? {}, root, 1)[0]?.line ?? dueStretches(cards(), color, lines, Date.now(), root.length).map((x) => x.line.slice(0, x.to))[0];
  const fitting = next ? lines.filter((l) => within(next, l)) : lines;
  return fitting[Math.floor(Math.random() * fitting.length)] ?? [];
}

/** From move 1: the bot plays into a saved line, and goes on by itself after it. */
function startGame(target = saved(root).lines.find((l) => l.join(',') === into) ?? pickLine()) {
  const s = begin('game');
  s.target = target;
  setLine([]);
  const o = loadNetwork('lite').then((wasm) => new Opponent(browserTransport('lite', wasm), RIVALS[strength]));
  // If it can't start, that is reported when it has to move.
  o.catch(() => {});
  rival = o;
  if (mine()) gameTurn(); else void rivalTurn();
}

/** How the game ended on the board, or undefined while it goes on. */
function result(): { score: string; text: string } | undefined {
  const c = new Chess(fen());
  if (c.isCheckmate()) return mine() ? { score: color === 'w' ? '0-1' : '1-0', text: 'Checkmate, the bot won' } : { score: color === 'w' ? '1-0' : '0-1', text: 'Checkmate, you won' };
  const again = line.slice(0, at).filter((m) => keyOf(m.after) === keyOf(fen())).length + Number(keyOf(fen()) === keyOf(START));
  return c.isDraw() || again >= 3 ? { score: '1/2-1/2', text: c.isStalemate() ? 'Draw by stalemate' : again >= 3 ? 'Draw by repetition' : 'Draw' } : undefined;
}

function gameTurn() {
  session!.state = result() ? 'end' : answer(cards(), fen()) ? 'ask' : 'play';
  render();
}

async function rivalTurn() {
  const s = session!;
  const here = fen();
  if (result()) { s.state = 'end'; return render(); }
  s.state = 'wait';
  render();
  const moves = line.slice(0, at).map((m) => m.lan);
  const began = Date.now();
  let uci: string | undefined;
  if (at < s.target.length && moves.every((m, i) => m === s.target[i])) uci = s.target[at];
  else {
    // What people of about its rating play here, and Stockfish at that rating when too few games got this far.
    uci = botMove(cards(), await statsOf(Number(strength) < 1600 ? 2 : 3).catch(() => ({})), here, new Set(), true);
    try { uci ??= await (await rival)?.move(moves); } catch { /* reported below */ }
  }
  await new Promise((done) => setTimeout(done, Math.max(0, 450 - (Date.now() - began))));
  if (!active || session !== s || s.state !== 'wait' || here !== fen()) return;
  const m = uci && play(new Chess(here), uci);
  if (!m) { s.stopped = 'Stockfish stopped, so the bot can’t go on'; s.state = 'end'; return render(); }
  push(m);
  gameTurn();
}

/** After the saved line, only real mistakes are worth stopping for. */
const SLIP = 0.1;
async function judgeGameMove() {
  const s = session!;
  const m = line[at - 1];
  s.state = 'wait';
  render();
  const wanted = () => active && session === s && s.state === 'wait' && line[at - 1] === m;
  await consider(m, wanted);
  if (!wanted()) return;
  if ((lossOf(m) ?? 0) <= SLIP || new Chess(m.after).isGameOver()) return void rivalTurn();
  s.slips++;
  s.ideas = false;
  s.state = 'slip';
  render();
}

/** The game so far, for the Review page. */
function gamePgn(): string {
  const c = new Chess();
  const you = localStorage.getItem('user') || 'You';
  const bot = `Bot (about ${strength})`;
  const score = result()?.score ?? '*';
  for (const [k, v] of [['Event', `Practice: ${bookName()}`], ['White', color === 'w' ? you : bot], ['Black', color === 'w' ? bot : you], ['Result', score], [color === 'w' ? 'BlackElo' : 'WhiteElo', strength]]) c.setHeader(k, v);
  for (const m of line.slice(0, at)) c.move(m.san);
  return c.pgn();
}

function grade(at: string, remembered: boolean) {
  const s = session!;
  const key = keyOf(at);
  const card = cards()[key];
  if (!card) return;
  if (s.kind === 'learn' || s.kind === 'game') {
    const id = moveId(color, at, card);
    if (remembered) s.missed.delete(id); else s.missed.add(id);
    if (s.fresh) s.learned++;
  }
  // A move that was never taught, or was shown a moment ago, says nothing about memory.
  if (!s.fresh && s.step?.kind !== 'again') { s.asked++; if (remembered) s.right++; }
  // The bot and random positions only test. New moves wait for the daily practice or a whole game, which goes through one line.
  if (s.fresh && s.kind !== 'learn' && s.kind !== 'game') return;
  const next = practised(card, remembered);
  if (next !== card) change(() => credit(repertoire(), color, key, next));
}

function attempt(m: Move) {
  const s = session!;
  if (s.state === 'guess') { push(m); s.state = 'check'; return void judge(); }
  if (s.state === 'play') { push(m); s.said = ''; return void judgeGameMove(); }
  const card = answer(cards(), fen());
  if (card && m.lan !== card.move) {
    s.wrong = m.san;
    if (s.state !== 'ask') return render();
    s.mixed = mixedUp(cards(), saved().spots, fen(), m.lan);
    if (s.mixed && s.step) s.twin = { line: [...s.mixed.line, m.lan], from: s.mixed.line.length, to: s.mixed.line.length + 1, book: s.step.book, kind: 'ask' };
    reveal();
    return;
  }
  const helped = s.state === 'show';
  if (!helped) s.fresh = !!card && isNew(card);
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
  // The reason for a new move is worth reading, also when the move was guessed.
  if (!helped && pausing()) return;
  setTimeout(() => { if (active && session === s && s.state === 'right') onward(); }, 500);
}

const pausing = () => session?.kind === 'learn' && session.fresh && !!answer(cards(), line[at - 1]?.before ?? START)?.note;
function onward() {
  const { kind } = session!;
  if (kind === 'positions') nextPosition(); else if (kind === 'learn') learnReply(); else if (kind === 'game') void rivalTurn(); else void botTurn();
}

function reveal() {
  const s = session!;
  const card = answer(cards(), fen());
  s.state = 'show';
  if (!s.wrong) s.mixed = undefined;
  s.fresh = !!card && isNew(card);
  grade(fen(), false);
  render();
}

// ---------- the user's games ----------
interface Checked { title: string; detail: string; color: Color; /** The named repertoire it was compared with, if any. */ book: string; moves: Move[]; ply: number; differs: boolean; text: string }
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
      const d = bestDeparture(repertoire(), side, moves);
      if (!d) continue;
      const no = Math.floor(d.ply / 2) + 1;
      const theirs = moves[d.ply - 1];
      list.push({
        title: `${side === 'w' ? 'White' : 'Black'} vs ${side === 'w' ? g.black : g.white}`, detail: g.detail, color: side, book: d.named?.id ?? '', moves, ply: d.ply, differs: d.kind === 'forgot',
        text: d.kind === 'forgot' ? `Move ${no}: you played ${d.played}, ${d.named ? `“${d.named.name}”` : 'your repertoire'} says ${d.saved}.` : `Move ${no}: no saved answer to ${theirs?.san ?? 'this position'}${d.named ? ` in “${d.named.name}”` : ''}.`,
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

/** Opens a repertoire: the one last open for that colour, unless `id` says which (empty for the main one). */
function choose(c: Color, to?: string) {
  leave();
  const id = to ?? book[c];
  color = c;
  book[c] = id;
  localStorage.setItem('openings-color', c);
  localStorage.setItem(`openings-book-${c}`, id);
  editing = '';
  imported = '';
  listing = false;
  root = start();
  setLine(root);
}

// ---------- rendering ----------
const number = (i: number) => (i % 2 === 0 ? `${i / 2 + 1}.` : '');
const lineText = (moves: Move[]) => moves.map((m, i) => `${number(i)}${number(i) ? ' ' : ''}${m.san}`).join(' ');
const sans = (ucis: string[]) => { const c = new Chess(); return ucis.map((u) => play(c, u)!).filter(Boolean); };
const openingOf = (moves: Move[]) => { for (let i = moves.length; i > 0; i--) { const n = names[keyOf(moves[i - 1].after)]; if (n) return n.slice(4); } return ''; };
const openingAt = () => openingOf(line.slice(0, at));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const colorName = () => (color === 'w' ? 'White' : 'Black');
const mainName = () => `Main ${colorName()} repertoire`;
const bookName = () => open()?.name ?? mainName();

/** Keeps a copy of the repertoire and the board next to the local app, for the MCP server in mcp/. The website doesn't do this. */
let shared = '';
let sharing: ReturnType<typeof setTimeout> | undefined;
function share() {
  if (HOSTED) return;
  clearTimeout(sharing);
  sharing = setTimeout(async () => {
    const body = JSON.stringify({ repertoire: repertoire(), board: { open: active, color, book: open()?.id ?? '', band, moves: here(), mode: session?.state ?? 'explore' } });
    if (body === shared) return;
    shared = body;
    try { await fetch('/api/openings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }); } catch { shared = ''; }
  }, 200);
}

/** What the panel showed last, so it only keeps its scroll position on the same screen. */
let shown = '';
function render() {
  if (!active) return;
  const screen = `${tab} ${color}${book[color]}${editing} ${session?.state} ${here().join(' ')}`;
  share();
  // Stockfish may answer while a note or a name is being written.
  const drafts = [...document.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('#note, #book-form [id]')].map((d) => ({ id: d.id, text: d.value, from: d.selectionStart, to: d.selectionEnd, focused: d === document.activeElement }));
  const scrolled = document.querySelector('#panel .openings')?.scrollTop ?? 0;
  // Counting takes a moment with many repertoires, and nobody needs it halfway.
  const todo = session ? 0 : dueBy(Date.now()) + freshToday();
  $('#panel').innerHTML = `
    <header><div class="seg" role="group" aria-label="Your colour">${(['w', 'b'] as const).map((c) => `<button data-op="color ${c}" aria-pressed="${c === color}">${c === 'w' ? 'White' : 'Black'}</button>`).join('')}</div>
      <nav>${([['build', 'Repertoire'], ['practise', 'Practise'], ['games', 'Games']] as const).map(([t, label]) => `<button data-op="tab ${t}" aria-pressed="${t === tab}">${label}${t === 'practise' && todo ? ` <span class="count" title="${plural(todo, 'move')} to practise today">${todo}</span>` : ''}</button>`).join('')}</nav></header>
    <div class="body openings">${problem ? `<p class="error">${problem}</p>` : ''}${session?.kind === 'build' ? guideHtml() : session?.kind === 'game' ? gameHtml() : session ? sessionHtml() : editing ? bookFormHtml() : tab === 'build' ? buildHtml() : tab === 'practise' ? practiseHtml() : gamesHtml()}</div>
    ${tab === 'build' && !session ? `<footer>
      <button data-op="go start" aria-label="First move" title="First move (↑)">⏮</button><button data-op="go prev" aria-label="Previous move" title="Previous move (←)">◀</button>
      <button data-op="go next" aria-label="Next move" title="Next move (→)">▶</button><button data-op="go end" aria-label="Last move" title="Last move (↓)">⏭</button></footer>` : ''}`;
  for (const d of drafts) {
    const field = document.getElementById(d.id) as HTMLTextAreaElement | null;
    if (!field) continue;
    field.value = d.text;
    if (d.focused) { field.focus(); field.setSelectionRange(d.from ?? 0, d.to ?? 0); }
  }
  if (screen === shown) $('#panel .openings').scrollTop = scrolled;
  shown = screen;
  renderBoard();
  // While the user is trying a move, Stockfish already looks, but says nothing.
  if (hints() || session?.state === 'guess' || session?.state === 'play') void think();
}

function renderBoard() {
  const c = new Chess(fen());
  const turn = c.turn() === 'w' ? 'white' : 'black';
  const asking = !!session && ['ask', 'show', 'guess', 'play'].includes(session.state);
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

const bandHtml = () => `<label>Opponents rated <select data-op="band">${BAND_ORDER.map((i) => option(String(i), BANDS[i], String(band))).join('')}</select></label>`;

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
    const fresh = reply ? newCount(path) : 0;
    const lines = reply ? saved(path).lines.length : 0;
    const status = !reply ? '<span class="todo">No answer yet</span>'
      : `<span class="ok">You play ${esc(play(new Chess(m.after), reply.move)?.san ?? '')}</span>${lines > 1 ? ` · ${lines} lines` : ''}${stats && share ? ` · ${depth(known(path))} deep` : ''}${due ? ` · ${due} due` : ''}${fresh ? ` · ${fresh} to learn` : ''}`;
    return `<button class="game reply" data-op="line ${path.join(',')}"><span><b>${number(moves.length) || `${(moves.length + 1) / 2}…`} ${esc(m.san)}</b> ${esc(names[keyOf(m.after)]?.slice(4) ?? '')}</span><span>${often(share)}</span><small>${status}</small><i style="width:${share * 100}%"></i></button>`;
  }).join('');
  return `<div class="replies"><b>${moves.length ? `They answer ${esc(moves.at(-1)!.san)} with` : 'They start with'}</b>${rows || '<p class="dim">Too few games reach this position for statistics. You can still play their move on the board and save your answer.</p>'}</div>${stats && !games && rows ? '<p class="dim">Too few games reach this position for statistics.</p>' : ''}`;
}

const SHOWN = 40;
function linesHtml(lines: string[][], top: boolean) {
  if (!lines.length) return '';
  const row = (l: string[]) => {
    const moves = sans(l);
    const from = moves.slice(at);
    const text = from.map((m, i) => `${number(at + i) || (i ? '' : `${(at + 1) / 2}…`)}${number(at + i) || !i ? ' ' : ''}${m.san}`).join(' ');
    return `<button class="game" data-op="line ${l.join(',')}"><b>${esc(openingOf(moves) || 'Unnamed opening')}</b><small>${esc(text)}</small></button>`;
  };
  if (lines.length > 5 && !listing) return `<div class="saved"><button data-op="lines">Show all ${lines.length} lines${top ? '' : ' from here'}</button></div>`;
  return `<div class="saved"><b>${top ? `${esc(bookName())} · ${plural(lines.length, 'line')}` : `${plural(lines.length, 'saved line')} from here`}</b>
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
    : s.state === 'done' ? box('Your repertoire is filled out', `You have an answer to all the ${s.level ? 'fairly ' : ''}common moves${root.length > start().length ? ' from here' : ''}${s.skipped.size ? ', except the ones you skipped' : ''}.${rarer > 0 ? ' You can go on with rarer ones.' : ''}`, `${rarer > 0 ? `<button class="primary" data-op="rarer ${rarer}">Add rarer moves</button>` : ''}${STOP}`)
    : s.state === 'end' ? box(s.count ? 'Line saved' : 'Nothing to add here', `${start().length ? `You now know your next ${depth(now)} after ${lineText(sans(start()))}` : `In an average game you now know your first ${depth(now)}`}${gained}. ${left ? 'Next up is a different line.' : 'That was the last common one.'}`, `<button class="primary" data-op="nextbuild">${left ? 'Next line' : 'Go on'}</button>${new Chess(fen()).isGameOver() ? '' : '<button data-op="longer">Keep going</button>'}${s.count ? '<button data-op="recall">Play it from memory</button>' : ''}${undoButton(s)}${STOP}`)
    : box(last && last.color === color ? `${last.san} saved` : 'One moment…', '', undoButton(s) + STOP);
  return `${main}
    ${lineHtml()}
    ${s.state === 'done' ? '' : `<div><p class="dim">Move ${Math.min(s.limit, s.count + (s.state === 'guess' || s.state === 'check' ? 1 : 0))} of ${s.limit} in this line</p><progress max="${s.limit}" value="${s.count}" aria-label="Moves in this line"></progress></div>`}
    <p class="dim">${s.added > 0 ? `${plural(s.added, 'move')} added` : ''}${s.added > 0 && left ? ` · ${plural(left, 'common position')} left to answer` : ''}</p>
    <div class="settings plain">${bandHtml()}${quickHtml()}</div>`;
}

/** Your note on a saved move, shown when you forget it. */
function noteHtml(card: Card) {
  if (noting) return `<form id="note-form"><label for="note">Why this move?</label><textarea id="note" rows="3" maxlength="${NOTE_LENGTH}">${esc(card.note ?? '')}</textarea><div class="row"><button class="primary">Save note</button><button type="button" data-op="note">Cancel</button></div></form>`;
  return card.note ? `<p class="note">${esc(card.note)}</p>` : '';
}

/** Which repertoire is open, and making another. */
function bookHtml() {
  const list = namedOf(repertoire(), color);
  return `<div class="row books">${list.length ? `<select data-op="book" aria-label="Repertoire">${option('', mainName(), open()?.id ?? '')}${list.map((n) => option(n.id, esc(n.name), open()?.id ?? '')).join('')}</select>` : ''}${open() ? '<button data-op="edit">Edit</button>' : ''}<button data-op="new">New repertoire</button></div>`;
}

/** Naming a new repertoire, or renaming, describing and deleting the open one. */
function bookFormHtml() {
  const n = editing === 'edit' ? open() : undefined;
  if (n) return `<form id="book-form" class="bubble"><h2>Edit repertoire</h2><label for="book-name">Name</label><input id="book-name" required maxlength="${NAME_LENGTH}" autocomplete="off" value="${esc(n.name)}" />
    <label for="book-about">Plan (optional)</label><textarea id="book-about" rows="4" maxlength="${ABOUT_LENGTH}">${esc(n.about)}</textarea>
    <div class="row"><button class="primary">Save</button><button type="button" data-op="cancel">Cancel</button></div>
    <button type="button" class="danger" data-op="delete">Delete this repertoire</button></form>`;
  const moves = line.slice(0, at);
  return `<form id="book-form" class="bubble"><h2>New repertoire</h2><label for="book-name">Name</label><input id="book-name" required maxlength="${NAME_LENGTH}" autocomplete="off" placeholder="${esc(openingAt() || 'King’s Gambit')}" />
    <div class="row"><span>You play</span><div class="seg" role="group" aria-label="Your colour">${(['w', 'b'] as const).map((c) => `<button type="button" data-op="color ${c}" aria-pressed="${c === color}">${c === 'w' ? 'White' : 'Black'}</button>`).join('')}</div></div>
    ${moves.length ? `<p>Starts after <b>${esc(lineText(moves))}</b> <span class="dim">${esc(openingAt())}</span></p>` : '<p class="dim">For one opening only? Play its first moves on the board, for both sides. Otherwise it covers everything from move 1.</p>'}
    <div class="row"><button class="primary">Create</button>${moves.length ? '<button type="button" data-op="go start">Clear moves</button>' : ''}<button type="button" data-op="cancel">Cancel</button></div></form>`;
}

const IMPORT = '<label class="file">Import PGN<input type="file" data-op="import" accept=".pgn,.txt" /></label>';

function buildHtml() {
  const card = mine() ? answer(cards(), fen()) : undefined;
  const unsaved = line.slice(0, at).filter((m) => m.color === color && answer(cards(), m.before)?.move !== m.lan);
  const noteOf = card ?? (at && !mine() ? answer(cards(), line[at - 1].before) : undefined);
  const noteButton = noting || unsaved.length ? '' : `<button data-op="note">${noteOf?.note ? 'Edit note' : 'Note'}</button>`;
  const replaced = unsaved.map((m) => [answer(cards(), m.before)?.move, m] as const).filter(([old]) => old).map(([old, m]) => `${play(new Chess(m.before), old!)?.san} with ${m.san}`);
  const prior = at && !mine() ? line[at - 1] : undefined;
  const { lines } = unsaved.length ? { lines: [] } : saved(from());
  const named = open();
  const first = start();
  // At the start of the open repertoire, or on the way there.
  const top = from() === first || (at === first.length && within(first, here()));
  const intro = top && at === first.length && !saved().lines.length;
  const home = top && at === first.length && !intro;
  const level = home ? levelFor(first) : -1;
  const left = level < 0 ? 0 : gapsAt(level, first).length;
  const due = intro || unsaved.length ? 0 : dueCount(from());
  // On your own turn, the interesting part is what they do after your saved move.
  const next = card ? play(new Chess(fen()), card.move) : undefined;
  const total = home ? known() : 0;
  return `${bookHtml()}
    ${intro ? `<div class="bubble"><h2>${named ? `Build “${esc(named.name)}”` : `Build your ${colorName()} repertoire`}</h2>${first.length ? `<p>It starts after <b>${esc(lineText(sans(first)))}</b>.</p>` : ''}<p>The program plays ${color === 'w' ? 'Black' : 'White'}. You try a move first, then see what Stockfish thinks and choose which move to save. After ${LINE} moves it goes on to a different line.</p><div class="row"><button class="primary" data-op="build" ${stats ? '' : 'disabled'}>Start building</button></div>${quickHtml()}</div><div class="bubble"><h2>Already have moves you play?</h2><p>Start from ${named ? '' : 'your own chess.com games, or from '}a PGN file made elsewhere.</p><div class="row">${named ? '' : '<button data-op="tab games">Use my games</button>'}${IMPORT}</div></div><small>You can also play moves for both sides on the board and save them yourself.</small>`
      : line.length ? `<div class="crumbs"><button data-op="to 0">Start</button>${line.map((m, i) => `<button data-op="to ${i + 1}" aria-current="${i + 1 === at}">${number(i)}${esc(m.san)}</button>`).join('')}<div class="dim">${esc(openingAt())}</div></div>` : ''}
    ${imported ? `<div class="row"><span class="ok" role="status">${esc(imported)}</span>${undoImport ? '<button data-op="unimport">Undo import</button>' : ''}</div>` : ''}
    ${home && named?.about ? `<p class="note">${esc(named.about)}</p>` : ''}
    ${home && total ? `<p>${first.length ? 'From here you know your next' : 'In an average game you know your first'} <b>${depth(total)}</b>${first.length ? ' in an average game' : ''}.${left ? ` ${plural(left, 'common position')} left to answer.` : ''}</p>` : ''}
    ${unsaved.length ? `<div class="row"><button class="primary" data-op="save">Save ${unsaved.length === 1 ? `${esc(unsaved[0].san)} as my move` : `my ${unsaved.length} moves`}</button></div>${replaced.length ? `<small>This replaces ${esc(replaced.join(', '))}.</small>` : ''}`
      : prior && !top ? `<div class="row"><span class="ok">✓ ${esc(prior.san)} is saved as your move</span>${noteButton}<button data-op="remove">Remove</button></div>` : ''}
    ${card ? `<div class="row"><span>You play</span><button data-op="play ${card.move}">${esc(next?.san ?? '')}</button><button data-op="change" aria-expanded="${changing}">Change</button>${noteButton}<button data-op="remove">Remove</button></div>` : ''}
    ${noteOf && !unsaved.length ? noteHtml(noteOf) : ''}
    ${unsaved.length || intro ? '' : `<div class="row"><button ${top ? 'class="primary"' : ''} data-op="build" ${stats ? '' : 'disabled'}>${top ? 'Keep building' : 'Build from here'}</button>${lines.length ? `<button data-op="practise">Practise${due ? ` (${due} due)` : ''}</button>` : ''}</div>`}
    ${intro || new Chess(fen()).isGameOver() ? '' : !mine() ? repliesHtml(line.slice(0, at)) : card && !changing ? (next && !new Chess(next.after).isGameOver() ? repliesHtml([...line.slice(0, at), next]) : '') : movesHtml()}
    ${linesHtml(lines, top)}
    ${home ? `<div class="row small">${IMPORT}<button data-op="export">Export PGN</button></div>` : ''}
    <div class="settings plain">${bandHtml()}</div>`;
}

const LEVELS_TEXT: [Level, string][] = [['known', 'Known well'], ['learning', 'Learning'], ['new', 'Not learned yet']];
/** How far the open repertoire is learned. */
function progressHtml(spots: Spot[]) {
  const count = (l: Level) => spots.filter((p) => levelOf(cardAt(p)) === l).length;
  const left = count('new');
  const all = known(root);
  const learned = stats && all ? movesKnown(learnedOnly(cards()), color, stats, root) : 0;
  const days = Math.ceil(left / pace);
  return `<div class="bubble"><h2>${esc(bookName())}</h2>
    <div class="levels" aria-hidden="true">${LEVELS_TEXT.map(([l]) => `<i class="${l}" style="flex-grow:${count(l)}"></i>`).join('')}</div>
    <p class="legend">${LEVELS_TEXT.map(([l, text]) => `<span><i class="${l}"></i>${text} <b>${count(l)}</b></span>`).join('')}</p>
    ${all ? `<p class="dim">In an average game${root.length ? ' from here' : ''} you have learned ${learned.toFixed(1)} of the ${depth(all)} you have saved.</p>` : ''}
    ${left ? `<p class="dim">At ${pace} a day, you will have seen them all in ${plural(days, 'day')}.</p>` : ''}</div>`;
}

/** Moves missed again and again. */
function stubbornHtml(spots: Spot[]) {
  const list = spots.filter((p) => (cardAt(p).lapses ?? 0) >= STUBBORN && levelOf(cardAt(p)) !== 'known').sort((a, b) => cardAt(b).lapses! - cardAt(a).lapses!).slice(0, 5);
  if (!list.length) return '';
  return `<div class="saved"><b>Moves you keep missing</b>${list.map((p) => { const c = cardAt(p); return `<button class="game" data-op="look ${p.line.join(',')}"><b>${esc(play(new Chess(p.fen), c.move)?.san ?? '')}</b><small>${esc(lineText(sans(p.line)) || 'First move')}</small><small>${c.note ? esc(c.note) : 'No note yet. Write down why this is the move.'}</small></button>`; }).join('')}</div>`;
}

/** Today's practice, how far it has come, and other ways to practise. */
function practiseHtml() {
  const t = saved(root);
  const now = Date.now();
  const due = dueBy(now);
  if (!t.spots.length && !due) return `${bookHtml()}<div class="bubble"><h2>Nothing to practise yet</h2><p>Save some moves in ${esc(bookName())} first.</p><button class="primary" data-op="tab build">Build your repertoire</button></div>`;
  const where = sans(root);
  const fresh = freshToday();
  const left = newCount(root);
  const tomorrow = dueBy(dayStart(now, 1));
  const from = taking().filter((b) => treeOf(b).spots.some((p) => isDue(answer(b.cards, p.fen)!, now)));
  const parts = [due ? `<b>${plural(due, 'move')}</b> to review${from.length > 1 ? ` in ${from.length} repertoires` : from[0] && from[0].id !== current().id ? ` in ${esc(repertoire().named[from[0].id]?.name ?? 'your main repertoire')}` : ''}` : '', fresh ? `<b>${plural(fresh, 'new move')}</b> from ${esc(bookName())}` : ''].filter(Boolean);
  const today = parts.length
    ? `<p>${parts.join(' and ')}.</p><div class="row"><button class="primary" data-op="start today" ${stats || problem ? '' : 'disabled'}>Start</button></div>`
    : `<p>You’re done for today. ${tomorrow ? `${plural(tomorrow, 'move')} to review tomorrow.` : 'Nothing is due tomorrow either.'}</p>${left ? `<div class="row"><button data-op="start more">Learn ${Math.min(LINE, left)} more</button></div>` : ''}`;
  const tests = testable().length;
  return `${bookHtml()}${partial() ? `<div class="row"><span>Only <b>${esc(openingOf(where) || lineText(where))}</b> <small>${esc(lineText(where))}</small></span><button data-op="all">Practise everything</button></div>` : ''}
    <div class="bubble"><h2>Today</h2>${today}</div>
    ${t.spots.length ? `${newGameHtml(t.lines)}${progressHtml(t.spots)}${stubbornHtml(t.spots)}
    <div class="bubble"><h2>Test yourself</h2><p>Play through your lines with the bot, or get random positions${tests < t.spots.length ? ' you have learned' : ''}.</p>
      <label class="check"><input type="checkbox" data-op="bot" ${anything ? 'checked' : ''} /> The bot may play moves I have no answer to, so I can add one</label>
      <div class="row"><button data-op="start bot">Play my lines</button><button data-op="start positions">Random positions</button></div></div>` : ''}
    <div class="settings plain"><label>New moves a day <select data-op="pace">${PACES.map((n) => option(String(n), String(n), String(pace))).join('')}</select></label>${bandHtml()}</div>`;
}

/** Setting up a whole game. */
function newGameHtml(lines: string[][]) {
  if (!lines.some((l) => l.join(',') === into)) into = '';
  const skip = root.length;
  const label = (l: string[]) => { const moves = sans(l); return moves.slice(skip).map((m, i) => `${number(skip + i) || (i ? '' : `${(skip + 1) / 2}…`)}${number(skip + i) || !i ? ' ' : ''}${m.san}`).join(' ') || lineText(moves); };
  return `<div class="bubble"><h2>Play a whole game</h2><p>You start at move 1 and the bot plays into the line you choose. After that it goes on by itself. You are told when a move is wrong.</p>
    <select data-op="into" aria-label="Line to play">${option('', 'Pick the line I need most', into)}${lines.map((l) => option(l.join(','), esc(label(l)), into)).join('')}</select>
    <div class="row"><button class="primary" data-op="start game" ${stats || problem ? '' : 'disabled'}>Play</button><label>Bot rated about <select data-op="strength">${Object.keys(RIVALS).map((n) => option(n, n, strength)).join('')}</select></label></div></div>`;
}

/** A whole game against the bot. */
function gameHtml() {
  const s = session!;
  const last = at ? line[at - 1] : undefined;
  const card = answer(cards(), fen());
  const best = play(new Chess(fen()), card?.move ?? '')?.san;
  const theirs = last ? `The bot played ${last.san}` : 'You start';
  const misses = card?.lapses ?? 0;
  const quit = '<button data-op="resign">End game</button>';
  const better = s.state === 'slip' ? play(new Chess(last!.before), evals.get(last!.before)?.lines[0]?.pv[0] ?? '')?.san : '';
  // Right after the last saved move, say that the line is over.
  const past = s.state === 'play' && at > 1 && !!answer(cards(), line[at - 2].before);
  const score = [s.asked ? `You remembered ${s.right} of ${s.asked} saved moves.` : '', s.learned ? `${plural(s.learned, 'move')} ${s.learned === 1 ? 'was' : 'were'} new.` : '', at > s.target.length ? (s.slips ? `After the line you made ${plural(s.slips, 'mistake')}.` : 'You made no big mistakes after the line.') : ''].filter(Boolean).join(' ');
  const main = s.state === 'ask' ? box(theirs, 'What do you play?', `<button data-op="reveal">Show me</button>${quit}`)
    : s.state === 'show' ? box(s.wrong ? `${s.wrong} is not your move here` : `Your move here is ${best}`, `${s.wrong && s.mixed ? `You play ${s.wrong} in a similar position, after ${lineText(sans(s.mixed.line))}. ` : ''}Play ${best} on the board to go on.`, quit, 'show')
    : s.state === 'right' ? box('Correct', `${last?.san} is your move.`, quit, 'right')
    : s.state === 'play' ? box(theirs, s.said || (past ? 'Your saved line ends here. Play on by yourself; you’ll be told if you make a mistake.' : 'Your turn.'), quit)
    : s.state === 'slip' ? box(verdict(last!), s.ideas ? `Better was ${better}.` : 'Take it back and look for something better?', `<button class="primary" data-op="takeback">Take it back</button>${s.ideas || !better ? '' : '<button data-op="ideas">Show me</button>'}<button data-op="playon">Play on</button>`, 'show')
    : s.state === 'end' ? box(result()?.text ?? (s.stopped || 'Game ended'), score, `<button class="primary" data-op="start again">Play this line again</button>${at > 1 ? '<button data-op="analyse">Review this game</button>' : ''}<button data-op="finish">Done</button>`)
    : box('The bot is thinking…', '', quit);
  // The reason for your last saved move stays in view while the bot answers.
  const own = line.slice(0, at).findLast((m) => m.color === color);
  const note = own && s.state !== 'show' && s.state !== 'slip' && s.state !== 'end' ? answer(cards(), own.before) : undefined;
  return `${main}
    ${s.state === 'show' && card ? `${misses >= STUBBORN && !noting ? `<p>You have missed this on ${plural(misses, 'day')}. Put the reason for ${esc(best ?? '')} in your own words.</p>` : ''}${noteHtml(card)}${noting ? '' : `<div class="row small"><button data-op="note">${card.note ? 'Edit note' : 'Write down why'}</button></div>`}` : ''}
    ${note?.note && note.move === own!.lan ? `<p class="note"><b>${esc(own!.san)}</b> ${esc(note.note)}</p>` : ''}
    ${at < s.target.length && s.state !== 'end' ? `<progress max="${s.target.length}" value="${at}" aria-label="How far into the line"></progress>` : ''}
    <b>${esc(bookName())}</b>
    ${lineHtml()}`;
}

/** Learning, random positions or the bot. */
function sessionHtml() {
  const s = session!;
  const last = at ? line[at - 1] : undefined;
  const card = answer(cards(), fen());
  const best = play(new Chess(fen()), card?.move ?? '')?.san;
  const theirs = last ? `${s.kind === 'bot' ? 'The bot' : 'They'} played ${last.san}` : 'You start';
  const skip = s.kind === 'bot' ? '<button data-op="next">New line</button>' : '';
  const over = new Chess(fen()).isGameOver();
  const score = [s.asked ? `You remembered ${s.right} of ${s.asked} straight away.` : '', s.learned ? `You learned ${plural(s.learned, 'new move')}.` : ''].filter(Boolean).join(' ');
  const isFresh = s.kind === 'learn' && !s.resume && s.state === 'ask' && !!card && isNew(card);
  const plan = isFresh && at === s.step?.from ? open()?.about : '';
  const mixed = s.state === 'show' && s.wrong && s.mixed ? ` That is your move in a similar position, after ${lineText(sans(s.mixed.line))}.` : '';
  const misses = card?.lapses ?? 0;
  const tomorrow = s.state === 'end' && s.kind === 'learn' && !s.resume ? dueBy(dayStart(Date.now(), 1)) : 0;
  const more = s.state === 'end' && s.kind === 'learn' && !s.resume && newCount(root) > 0;
  const main = s.state === 'check' ? checkHtml(s)
    : s.state === 'guess' ? guessHtml(s, `${theirs}${last ? ', and you have no answer yet' : ''}`, skip)
    : isFresh ? box(`New move: ${theirs[0].toLowerCase()}${theirs.slice(1)}`, 'Try to find your move first. Even a wrong guess makes it easier to remember.', `<button data-op="reveal">Show me</button>${STOP}`)
    : s.state === 'ask' ? box(theirs, 'What do you play?', `<button data-op="reveal">Show me</button>${skip}${STOP}`)
    : s.state === 'show' ? box(`Your move here is ${best}`, `${s.wrong ? `You played ${s.wrong}.${mixed} ` : ''}Play ${best} on the board to go on.`, skip + STOP, 'show')
    : s.state === 'right' ? box('Correct', `${last?.san} is your move.`, `${pausing() ? '<button class="primary" data-op="onward">Next</button>' : ''}${skip}${STOP}`, 'right')
    : s.state === 'wait' || s.state === 'done' ? box(s.said || 'The bot is thinking…', '', undoButton(s) + skip + STOP)
    : s.kind === 'positions' ? box('You’ve been through them all', score, `<button class="primary" data-op="start positions">Go again</button>${STOP}`)
    : s.kind === 'learn' ? (s.resume ? box('You know this line', score, `<button class="primary" data-op="resume">Next line</button>${STOP}`)
      : box('Done for today', `${score} ${tomorrow ? `${plural(tomorrow, 'move')} to review tomorrow.` : ''}`.trim(), `<button class="primary" data-op="finish">Done</button>${more ? `<button data-op="start more">Learn ${Math.min(LINE, newCount(root))} more</button>` : ''}<button data-op="start game">Play a whole game</button>`))
    : box(over ? 'The game is over' : 'End of the line', over ? '' : s.free ? 'The bot has no more moves here.' : `Your saved moves stop here.${s.pool.length ? '' : ' You’ve now played every line.'}`, `<button class="primary" data-op="next">${s.pool.length ? 'Next line' : 'Go again'}</button>${over || s.free ? '' : '<button data-op="further">Keep playing</button>'}${undoButton(s)}${STOP}`);
  const left = s.kind === 'positions' ? s.queue.length : 0;
  const reason = s.state === 'show' && card ? `${misses >= STUBBORN && !noting ? `<p>You have missed this on ${plural(misses, 'day')}. Put the reason for ${esc(best ?? '')} in your own words: what does it threaten or stop?</p>` : ''}${noteHtml(card)}${noting ? '' : `<div class="row small"><button data-op="note">${card.note ? 'Edit note' : 'Write down why'}</button></div>`}`
    : s.state === 'right' && pausing() ? `<p class="note">${esc(answer(cards(), last!.before)!.note!)}</p>` : '';
  const total = s.done + s.steps.length + 1;
  return `${main}
    ${reason}
    ${plan ? `<p class="note">${esc(plan)}</p>` : ''}
    ${s.kind === 'learn' && s.state !== 'end' && total > 1 ? `<progress max="${total}" value="${s.done}" aria-label="Practice done"></progress>` : ''}
    ${s.asked && s.state !== 'end' ? `<p class="dim">${s.right} of ${s.asked} right${left ? ` · ${left} left` : ''}</p>` : ''}
    ${s.kind === 'learn' && s.state !== 'end' ? `<b>${esc(bookName())}</b>` : ''}
    ${lineHtml()}
    ${s.added > 0 ? `<p class="dim">${plural(s.added, 'move')} added</p>` : ''}`;
}

/** The saved moves that weren't played in the games just checked, each once. */
function forgotten(): Step[] {
  const out = new Map<string, Step>();
  for (const g of checked?.list ?? []) {
    const m = g.moves[g.ply];
    const card = g.differs && m ? answer(g.book ? repertoire().named[g.book]?.cards ?? {} : repertoire()[g.color], m.before) : undefined;
    if (card && card.move !== m.lan) out.set(moveId(g.color, m.before, card), { line: [...g.moves.slice(0, g.ply).map((x) => x.lan), card.move], from: g.ply, to: g.ply + 1, book: { color: g.color, id: g.book }, kind: 'ask' });
  }
  return [...out.values()];
}

function gamesHtml() {
  const c = checked;
  const differs = c?.list.filter((g) => g.differs).length ?? 0;
  const row = (g: Checked, i: number) => `<button class="game" data-op="open ${i}"><span><b>${esc(g.title)}</b></span><span class="${g.differs ? 'todo' : 'dim'}">${g.differs ? 'Different' : 'New'}</span><small>${esc(g.text)}</small><small>${esc(g.detail)}</small></button>`;
  return `<form id="games-form"><label for="games-user">See where your chess.com games left your repertoire</label>
      <div class="row"><input id="games-user" autocomplete="off" spellcheck="false" placeholder="chess.com username" value="${esc(localStorage.getItem('user') ?? '')}" /><button class="primary" ${checking || adopting ? 'disabled' : ''}>${checking ? 'Checking…' : 'Check'}</button></div></form>
    <p class="error" role="alert"></p>
    ${adopting ? `<div class="bubble"><h2>One moment…</h2><p role="status">${esc(adopting)}</p></div>` : adopted ? `<div class="bubble"><h2>Done</h2><p role="status">${esc(adopted)}</p><div class="row"><button class="primary" data-op="main">See my repertoire</button></div></div>`
      : c?.usual ? `<div class="bubble"><h2>Save what you already play</h2><p>There ${c.usual === 1 ? 'is a position' : `are ${c.usual} positions`} without a saved answer where you usually play the same move. Stockfish checks each one, and only sound moves are saved, in your main repertoires.</p><div class="row"><button class="primary" data-op="adopt">Save my usual moves</button></div></div>` : ''}
    ${c ? `<p>${c.games ? `Checked your last ${plural(c.games, 'game')}. ${c.list.length ? `You played something other than your saved move in <b>${differs}</b>, and met something new in <b>${c.list.length - differs}</b>.` : (['w', 'b'] as const).some((c) => [repertoire()[c], ...namedOf(repertoire(), c).map((n) => n.cards)].some((x) => Object.values(x).some((k) => k.move))) ? 'None of them left a line you have saved.' : ''}` : 'No standard games found.'}</p>
    ${forgotten().length ? `<div class="row"><button class="primary" data-op="forgotten">Practise the ${forgotten().length === 1 ? 'move' : `${forgotten().length} moves`} you forgot</button></div>` : ''}
    ${c.list.map((g, i) => [g, i] as const).sort((a, b) => Number(b[0].differs) - Number(a[0].differs)).map(([g, i]) => row(g, i)).join('')}` : ''}`;
}

// ---------- events ----------
function act(op: string, arg: string) {
  if (op !== 'note') noting = false;
  if (op !== 'export') imported = '';
  // While making a new repertoire, its first moves stay on the board when the colour changes.
  if (op === 'color') { if (editing === 'new') color = arg as Color; else choose(arg as Color); }
  else if (op === 'tab') {
    leave();
    if (editing) choose(color);
    tab = arg as typeof tab;
    root = start();
    if (tab === 'practise' || !line.length) setLine(root);
  } else if (op === 'new') { tab = 'build'; editing = 'new'; setLine([]); render(); return document.getElementById('book-name')?.focus(); }
  else if (op === 'edit') { tab = 'build'; editing = 'edit'; }
  else if (op === 'cancel') choose(color);
  else if (op === 'main') { tab = 'build'; choose(color, ''); }
  else if (op === 'delete') {
    const n = open()!;
    if (!confirm(`Delete “${n.name}” and its ${plural(Object.values(n.cards).filter((c) => c.move).length, 'saved move')}? This cannot be undone.`)) return;
    choose(color, '');
    return change(() => { repertoire().named[n.id] = { ...n, cards: {}, gone: true, t: Date.now() }; });
  } else if (op === 'go') { changing = false; at = arg === 'start' ? 0 : arg === 'end' ? line.length : Math.max(0, Math.min(line.length, at + (arg === 'next' ? 1 : -1))); }
  else if (op === 'to') { changing = false; at = Number(arg); }
  else if (op === 'play') { const m = play(new Chess(fen()), arg)!; return session ? attempt(m) : playMove(m); }
  else if (op === 'line') setLine(arg.split(','));
  else if (op === 'look') { tab = 'build'; root = start(); setLine(arg.split(',').filter(Boolean)); }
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
  } else if (op === 'practise') { root = from(); tab = 'practise'; }
  else if (op === 'all') { root = start(); setLine(root); }
  else if (op === 'start') {
    const { target } = session ?? {};
    leave();
    if (arg === 'game') return startGame();
    if (arg === 'again') return startGame(target);
    if (arg === 'today') return startToday();
    if (arg === 'more') return startToday(LINE);
    if (arg === 'positions') return startPositions();
    begin('bot');
    return nextLine();
  } else if (op === 'onward') return onward();
  else if (op === 'resign') session!.state = 'end';
  else if (op === 'playon') return void rivalTurn();
  else if (op === 'takeback') { at--; line = line.slice(0, at); session!.state = 'play'; session!.said = 'Try again.'; }
  else if (op === 'analyse') return host.review(gamePgn());
  else if (op === 'forgotten') { const steps = forgotten(); tab = 'practise'; root = start(); begin('learn').steps = mix(steps); return nextStep(); }
  else if (op === 'next') return nextLine();
  else if (op === 'recall') { root = start(); return startLine(here(), session!); }
  else if (op === 'resume') { session = session!.resume!; root = session.root; return nextBuild(); }
  else if (op === 'ideas') session!.ideas = true;
  else if (op === 'undo') return undo();
  else if (op === 'note') noting = !noting;
  else if (op === 'unimport') { change(() => undoImport?.()); if (!open()) choose(color, ''); }
  else if (op === 'lines') listing = true;
  else if (op === 'export') return download();
  else if (op === 'adopt') {
    adopting = 'Starting Stockfish…';
    let error = '';
    void adopt().catch((e: Error) => { error = e.message; }).then(() => { adopting = ''; render(); if (error && active && tab === 'games') $('#panel .body [role=alert]').textContent = error; });
  }
  else if (op === 'further') { session!.free = true; return void botTurn(); }
  else if (op === 'reveal') return reveal();
  else if (op === 'build') { root = from(); return startBuilding(); }
  else if (op === 'longer') { session!.going = true; session!.limit = session!.count + LINE; return void programReply(); }
  else if (op === 'nextbuild') return nextBuild();
  else if (op === 'rarer') { session!.level = Number(arg); return nextBuild(); }
  else if (op === 'skip') { session!.skipped.add(keyOf(fen())); return nextBuild(); }
  else if (op === 'pick') return pick(arg);
  else if (op === 'again') { at--; line = line.slice(0, at); return guess(); }
  else if (op === 'finish') { leave(); setLine(root); if (tab === 'build') root = start(); }
  else if (op === 'open') {
    const g = checked!.list[Number(arg)];
    choose(g.color, g.book);
    tab = 'build';
    line = g.moves.slice(0, g.ply);
    at = line.length;
  }
  render();
}

function download() {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([toPgn(cards(), color, open())], { type: 'application/x-chess-pgn' }));
  a.download = `${open()?.name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `${colorName().toLowerCase()}-repertoire`}.pgn`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** What an import changed in one repertoire is put back, unless something else changed it since. */
function takeBack(now: Cards, next: Cards, old: Cards) {
  for (const [k, card] of Object.entries(next)) if (card !== old[k] && now[k] === card) { if (old[k]?.move) now[k] = { ...old[k], t: Date.now() }; else removeAnswer(now, k); }
}

/** Adds every named repertoire in a file. One that is there already, by name and colour, only gets what it misses, unless the file says it replaces it. */
function importNamed(parts: ReturnType<typeof namedIn>) {
  const next = { ...repertoire(), named: { ...repertoire().named } };
  const old: Record<string, Named | undefined> = {};
  let [moves, made, kept, unreadable] = [0, 0, 0, 0];
  let first: Named | undefined;
  const replaced: Named[] = [];
  for (const { text, replace, ...part } of parts) {
    const same = namedOf(next, part.color).find((n) => n.name === part.name);
    const n: Named = !same ? { ...part, ...fresh(), cards: {} } : replace ? { ...same, start: part.start, about: part.about, t: Date.now(), cards: {} } : { ...same, cards: { ...same.cards } };
    saveStart(n);
    const done = importPgn(n.cards, n.color, text);
    if (same && replace) { n.cards = replaceCards(same.cards, n.cards); replaced.push(n); }
    old[n.id] = same;
    next.named[n.id] = n;
    first ??= n;
    if (!same) made++;
    moves += Object.values(n.cards).filter((c) => c.move).length - Object.values(same?.cards ?? {}).filter((c) => c.move).length;
    kept += done.kept.length;
    unreadable += done.unreadable;
  }
  const changed = made || moves || replaced.length;
  setRepertoire(next);
  tab = 'build';
  choose(first!.color, first!.id);
  imported = `${replaced.length && !made && replaced.length === parts.length ? `${replaced.map((n) => `“${n.name}”`).join(', ')} replaced. It now has ${plural(replaced.reduce((sum, n) => sum + Object.values(n.cards).filter((c) => c.move).length, 0), 'move')}.` : changed ? `${made ? `${plural(made, 'repertoire')} added, with ` : ''}${plural(moves, 'move')}${made ? '' : ' added'}.` : 'You already have everything in that file.'}${kept ? ` ${plural(kept, 'position')} already had another answer, and yours was kept.` : ''}${unreadable ? ` ${plural(unreadable, 'move')} could not be read.` : ''}`;
  undoImport = changed ? () => {
    for (const [id, before] of Object.entries(old)) {
      const n = repertoire().named[id];
      if (before) {
        takeBack(n.cards, next.named[id].cards, before.cards);
        if (replaced.some((r) => r.id === id)) repertoire().named[id] = { ...n, start: before.start, about: before.about, t: Date.now() };
      }
      else repertoire().named[id] = { ...n, cards: {}, gone: true, t: Date.now() };
    }
  } : undefined;
  render();
}

const fresh = () => ({ id: `r${crypto.getRandomValues(new Uint32Array(2)).join('')}`, t: Date.now() });
/** Your own moves on the way to the start of a repertoire belong to it too. */
const saveStart = (n: Named) => saveLine(n.cards, n.color, sans(n.start));

async function importFile(file: File) { importText(await file.text()); }
function importText(text: string) {
  const parts = namedIn(text);
  if (parts.length) return importNamed(parts);
  // Files made here say whose repertoire they hold.
  const side = /^\s*\[Orientation "(White|Black)"\]/im.exec(text)?.[1].toLowerCase();
  if (side && side !== colorName().toLowerCase()) choose(side === 'white' ? 'w' : 'b');
  const old = { ...cards() };
  const next = { ...old };
  const { added, kept, unreadable } = importPgn(next, color, text);
  const first = kept[0];
  imported = `${added ? `${plural(added, `${colorName()} move`)} added${open() ? ` to “${open()!.name}”` : ''}.` : `Nothing new for ${open() ? `“${open()!.name}”` : colorName()} in that file.`}${
    first ? ` In ${plural(kept.length, 'position')} the file plays something else than you do, and yours was kept: for example ${first.yours} instead of ${first.file.san} on move ${first.file.before.split(' ')[5]}.` : ''}${
    unreadable ? ` ${plural(unreadable, 'move')} could not be read.` : ''}`;
  undoImport = added ? () => takeBack(cards(), next, old) : undefined;
  if (added) change(() => Object.assign(cards(), next)); else render();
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
  /** Chooses the opponents' level by its name, such as 1800-2200. */
  setBand(name: string) {
    const b = BANDS.indexOf(name.replace('-', '–'));
    if (b >= 0) localStorage.setItem('openings-band', String((band = b)));
  },
  /** Adds the repertoires in a PGN. */
  add(text: string) { importText(text); },
  init(h: Host) {
    host = h;
    onChange(() => { memo.clear(); gapMemo.clear(); knownMemo.clear(); render(); });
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
      if (t.dataset.op === 'book') {
        choose(color, t.value);
        render();
      } else if (t.dataset.op === 'band') {
        band = Number(t.value);
        localStorage.setItem('openings-band', t.value);
        void loadStats();
        render();
      } else if (t.dataset.op === 'into') into = t.value;
      else if (t.dataset.op === 'strength') {
        strength = t.value;
        localStorage.setItem('openings-strength', strength);
      } else if (t.dataset.op === 'pace') {
        pace = Number(t.value);
        localStorage.setItem('openings-new', t.value);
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
      if (id === 'book-form') {
        e.preventDefault();
        const name = $<HTMLInputElement>('#book-name').value.trim();
        if (!name) return;
        const n: Named = editing === 'edit' ? { ...open()!, name, about: $<HTMLTextAreaElement>('#book-about').value.trim(), t: Date.now() } : { name, color, start: here(), about: '', cards: {}, ...fresh() };
        saveStart(n);
        change(() => { repertoire().named[n.id] = n; });
        choose(n.color, n.id);
        return render();
      }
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
    leave();
    editing = '';
    if (!line.length) setLine(start());
    root = start();
    void loadStats();
    void import('../data/openings.json').then((m) => { names = m.default as Record<string, string>; render(); });
    render();
  },
  hide() { const practising = session && tab === 'practise'; leave(); if (practising) setLine(root); active = false; stopEngine(); share(); },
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
