import type { Api } from '@lichess-org/chessground/api';
import type { DrawShape } from '@lichess-org/chessground/draw';
import type { Key } from '@lichess-org/chessground/types';
import { Chess, type Color, type Move } from 'chess.js';
import { ChessComGames } from '../import';
import { browserTransport, EnginePool, loadNetwork } from '../review/engine';
import { parseGame } from '../review/game';
import { play } from '../review/material';
import { ep, formatLine, formatScore, lineEp } from '../review/score';
import type { Line, PosEval } from '../review/types';
import { $, esc, legalDests, option } from '../ui/dom';
import { moveSound } from '../ui/sound';
import { answer, botMove, departure, gaps, keyOf, movesPlayed, nextReply, practised, removeAnswer, saveLine, START, tree, type Gap, type Spot, type Stats, type Tree } from './model';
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
/** Where practice or building starts: the moves to one part of the repertoire, or none for all of it. */
let root: string[] = [];
/** Showing the alternatives to a saved move. */
let changing = false;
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
  try {
    pool ??= loadNetwork('lite').then((wasm) => new EnginePool(1, () => browserTransport('lite', wasm), 3));
    // Only the position the user stays on is worth the work.
    await new Promise((r) => setTimeout(r, 150));
    if (!active || !wanted()) return;
    let job = running.get(at);
    if (!job) running.set(at, (job = pool.then((p) => p.analyse({ startFen: at, moves: [], turn: c.turn(), depth: 16 }, true))));
    evals.set(at, await job);
  } catch { pool = undefined; }
  running.delete(at);
  return evals.get(at);
}
/** Whether hints may show: always while building, and in practice only where there is nothing to remember. */
const hints = () => (session ? ['new', 'try', 'check'].includes(session.state) : tab === 'build');
async function think() {
  const at = fen();
  if (!evals.has(at) && (await evaluate(at)) && active && hints() && at === fen()) render();
}
function stopEngine() {
  void pool?.then((p) => p.close(), () => {});
  pool = undefined;
}

// ---------- practice and guided building ----------
interface Session {
  kind: 'positions' | 'bot' | 'build';
  /**
   * ask: waiting for the saved move. show: the saved move is shown and has to be played. right: it was correct.
   * wait: the bot is choosing. new: no saved answer here, the user picks one. try: the user picked one, not saved yet. end: nothing left.
   * guess: building, the user tries a move without help. check: how good it was, and which one to save. done: all is answered.
   */
  state: 'ask' | 'show' | 'right' | 'wait' | 'new' | 'try' | 'end' | 'guess' | 'check' | 'done';
  asked: number;
  right: number;
  missed: Set<string>;
  /** Positions still to come. */
  queue: Spot[];
  /** Lines the bot hasn't played yet, the one it is playing, and whether it now goes beyond saved lines. */
  pool: string[][];
  target: string[];
  free: boolean;
  /** Building: moves saved in this line and in total, how rare the positions get, lines the user skipped, and whether Stockfish has looked. */
  count: number;
  added: number;
  level: number;
  skipped: Set<string>;
  judged: boolean;
}
let session: Session | undefined;

function shuffle<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}
const begin = (kind: Session['kind']) => { session = { kind, state: 'wait', asked: 0, right: 0, missed: new Set(), queue: [], pool: [], target: [], free: false, count: 0, added: 0, level: 0, skipped: new Set(), judged: false }; return session; };

/** Every saved position in random order, those due for practice first. */
function startPositions() {
  const due = (p: Spot) => (answer(cards(), p.fen)!.due <= Date.now() ? 0 : 1);
  begin('positions').queue = shuffle(saved(root).spots).sort((a, b) => due(a) - due(b));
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
  }
}

const LINE = 5;
function startBuilding() {
  const s = begin('build');
  const level = levelFor(root);
  s.level = Math.max(0, level);
  if (level >= 0) return nextBuild();
  // Nothing common is left here, so go on from this very position.
  setLine(root);
  if (!mine()) return void programReply();
  s.state = 'guess';
  render();
}

/** Goes to the most common position that still has no answer. */
function nextBuild() {
  const s = session!;
  const gap = gapsAt(s.level, root).find((g) => !s.skipped.has(keyOf(g.fen)));
  s.count = 0;
  s.state = gap ? 'guess' : 'done';
  if (gap) arriveAt(gap.line);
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
  if (!m || answer(cards(), m.after)) { s.state = 'end'; return render(); }
  push(m);
  s.state = new Chess(fen()).isGameOver() ? 'end' : 'guess';
  render();
}

/** Compares the move just tried with Stockfish's best ones. */
async function judge() {
  const s = session!;
  const m = line[at - 1];
  const wanted = () => active && session === s && s.state === 'check' && line[at - 1] === m;
  s.judged = false;
  render();
  const best = await evaluate(m.before, wanted);
  if (best && !best.lines.some((l) => l.pv[0] === m.lan)) await evaluate(m.after, wanted);
  if (!wanted()) return;
  s.judged = true;
  render();
}

function pick(uci: string) {
  const s = session!;
  const m = play(new Chess(line[at - 1].before), uci)!;
  at--;
  push(m);
  s.count++;
  s.added++;
  s.state = 'wait';
  change(() => saveLine(cards(), color, [m]));
  setTimeout(() => { if (active && session === s && s.state === 'wait' && fen() === m.after) void programReply(); }, 600);
}

/** Plays through every saved line in random order before repeating any. */
function nextLine() {
  const s = session!;
  if (!s.pool.length) s.pool = shuffle(saved(root).lines);
  s.target = s.pool.shift() ?? [];
  s.free = anything;
  setLine(root);
  if (mine()) yourTurn(); else void botTurn();
}

function yourTurn() {
  session!.state = new Chess(fen()).isGameOver() ? 'end' : answer(cards(), fen()) ? 'ask' : 'new';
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
  if (remembered) s.right++; else s.missed.add(key);
  const next = card && practised(card, remembered);
  if (next && next !== card) change(() => { cards()[key] = next; });
}

function attempt(m: Move) {
  const s = session!;
  if (s.state === 'new') { push(m); s.state = 'try'; return render(); }
  if (s.state === 'guess') { push(m); s.state = 'check'; return void judge(); }
  const card = answer(cards(), fen());
  if (card && m.lan !== card.move) {
    if (s.state === 'ask') reveal(); else render();
    return;
  }
  const helped = s.state === 'show';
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
    if (s.kind === 'positions') nextPosition(); else void botTurn();
  }, 600);
}

function reveal() {
  session!.state = 'show';
  grade(fen(), false);
  render();
}

// ---------- the user's games ----------
interface Checked { title: string; detail: string; color: Color; moves: Move[]; ply: number; differs: boolean; text: string }
let checked: { user: string; games: number; list: Checked[] } | undefined;
let checking = false;

async function checkGames(user: string) {
  const source = new ChessComGames(user);
  const list: Checked[] = [];
  let games = 0;
  // A new month may only have a few games so far, so look at up to three.
  for (let i = 0; i < 3 && games < 60 && source.hasMore; i++) {
    for (const g of (await source.more()).slice(0, 60 - games)) {
      let parsed;
      try { parsed = parseGame(g.pgn); } catch { continue; }
      const { headers, nodes, startFen } = parsed;
      const side: Color | undefined = headers.White?.toLowerCase() === user.toLowerCase() ? 'w' : headers.Black?.toLowerCase() === user.toLowerCase() ? 'b' : undefined;
      if (!side || startFen !== START) continue;
      games++;
      const moves = nodes.slice(1).map((n) => n.move!);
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
  checked = { user, games, list };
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

function push(m: Move) {
  if (line[at]?.lan !== m.lan) line = [...line.slice(0, at), m];
  at++;
  changing = false;
}

function playMove(m: Move) {
  push(m);
  moveSound(!!m.captured, /[+#]$/.test(m.san));
  render();
}

function choose(c: Color) {
  color = c;
  localStorage.setItem('openings-color', c);
  session = undefined;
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

function render() {
  if (!active) return;
  $('#panel').innerHTML = `
    <header><div class="seg" role="group" aria-label="Your colour">${(['w', 'b'] as const).map((c) => `<button data-op="color ${c}" aria-pressed="${c === color}">${c === 'w' ? 'White' : 'Black'}</button>`).join('')}</div>
      <nav>${([['build', 'Repertoire'], ['practise', 'Practise'], ['games', 'Games']] as const).map(([t, label]) => `<button data-op="tab ${t}" aria-pressed="${t === tab}">${label}</button>`).join('')}</nav></header>
    <div class="body openings">${problem ? `<p class="error">${problem}</p>` : ''}${tab === 'build' ? (session ? guideHtml() : buildHtml()) : tab === 'practise' ? practiseHtml() : gamesHtml()}</div>
    ${tab === 'build' && !session ? `<footer>
      <button data-op="go start" aria-label="First move" title="First move (↑)">⏮</button><button data-op="go prev" aria-label="Previous move" title="Previous move (←)">◀</button>
      <button data-op="go next" aria-label="Next move" title="Next move (→)">▶</button><button data-op="go end" aria-label="Last move" title="Last move (↓)">⏭</button></footer>` : ''}`;
  renderBoard();
  // While the user is trying a move, Stockfish already looks, but says nothing.
  if (hints() || session?.state === 'guess') void think();
}

function renderBoard() {
  const c = new Chess(fen());
  const turn = c.turn() === 'w' ? 'white' : 'black';
  const asking = !!session && ['ask', 'show', 'new', 'guess'].includes(session.state);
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

/** What people play here: your options on your turn, or the opponent's moves with your saved answers. */
function movesHtml() {
  const { games, moves } = movesPlayed(stats ?? {}, fen());
  const yours = mine();
  const c = new Chess(fen());
  if (c.isGameOver()) return '<p>The game is over here.</p>';
  const card = yours ? answer(cards(), fen()) : undefined;
  const all = new Map(moves.slice(0, 8).map((m) => [m.uci, m]));
  // Saved moves are always listed, even if hardly anyone plays them.
  for (const m of c.moves({ verbose: true })) {
    if ((yours ? card?.move === m.lan : answer(cards(), m.after)) && !all.has(m.lan)) all.set(m.lan, moves.find((x) => x.uci === m.lan) ?? { uci: m.lan, games: 0, share: 0, white: NaN });
  }
  const rows = [...all.values()].map((m) => {
    const mv = play(new Chess(fen()), m.uci);
    if (!mv) return '';
    const reply = yours ? undefined : answer(cards(), mv.after);
    const last = yours
      ? `${Number.isNaN(m.white) ? '' : `${Math.round(100 * (color === 'w' ? m.white : 1 - m.white))}%`}${card?.move === m.uci ? ' <span class="ok">✓</span>' : ''}`
      : reply ? `<span class="ok">${esc(play(new Chess(mv.after), reply.move)?.san ?? '')}</span>` : '<span class="dim">–</span>';
    return `<tr><td><button data-op="play ${m.uci}">${esc(mv.san)}</button></td><td><i class="bar" style="width:${Math.max(2, m.share * 90)}px"></i>${m.share ? `${Math.round(m.share * 100) || '<1'}%` : 'rare'}</td><td>${last}</td></tr>`;
  }).join('');
  const e = evals.get(fen());
  const engine = e ? e.lines.map((l) => { const mv = play(new Chess(fen()), l.pv[0]); return mv ? `<button data-op="play ${l.pv[0]}">${esc(mv.san)} <b>${formatLine(l)}</b></button>` : ''; }).join('') : '<span class="dim">thinking…</span>';
  return `${rows ? `<table class="moves-table"><thead><tr><th>${yours ? 'Popular moves' : 'They play'}</th><th>How often</th><th>${yours ? 'You score' : 'Your answer'}</th></tr></thead><tbody>${rows}</tbody></table>` : ''}
    ${stats && !games ? '<p class="dim">Too few games reach this position for statistics. You can still play any move on the board.</p>' : ''}
    ${yours ? `<div class="engine"><span class="dim">Stockfish likes</span>${engine}</div>` : ''}`;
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
  return `<div class="saved"><b>${at ? `${plural(lines.length, 'saved line')} from here` : `Your ${colorName()} repertoire · ${plural(lines.length, 'line')}`}</b>
    ${lines.slice(0, SHOWN).map(row).join('')}${lines.length > SHOWN ? `<small>${lines.length - SHOWN} more. Play a move to see fewer lines.</small>` : ''}</div>`;
}

/** What Stockfish thinks of the tried move next to its own favourites. Every row can be saved. */
function checkHtml(s: Session) {
  const m = line[at - 1];
  const best = evals.get(m.before);
  const after = evals.get(m.after);
  const options = (best?.lines ?? []).map((l) => ({ uci: l.pv[0], line: l as Line | undefined }));
  if (!options.some((o) => o.uci === m.lan)) options.push({ uci: m.lan, line: s.judged ? after?.lines[0] : undefined });
  const worth = (l?: Line) => (l ? lineEp(l, color) : -1);
  const own = options.find((o) => o.uci === m.lan)!.line;
  options.sort((a, b) => worth(b.line) - worth(a.line));
  const loss = own && best?.lines[0] ? worth(best.lines[0]) - worth(own) : undefined;
  const verdict = !s.judged ? `Checking ${m.san}…`
    : loss === undefined ? `${m.san} it is`
    : options[0].uci === m.lan ? `${m.san} is Stockfish’s top choice`
    : loss <= 0.02 ? `${m.san} is about as good as the top choice`
    : loss <= 0.05 ? `${m.san} is a good move`
    : loss <= 0.1 ? `${m.san} is playable, but there is better`
    : `${m.san} is a ${loss <= 0.2 ? 'mistake' : 'blunder'} here`;
  // The tried move is the natural one to keep, unless it's clearly weaker.
  const suggested = loss !== undefined && loss > 0.05 ? options[0].uci : m.lan;
  const { moves } = movesPlayed(stats ?? {}, m.before);
  const rows = !s.judged ? '' : options.map((o) => {
    const st = moves.find((x) => x.uci === o.uci);
    const san = play(new Chess(m.before), o.uci)?.san ?? o.uci;
    const you = o.uci === m.lan;
    return `<tr><td><button ${o.uci === suggested ? 'class="primary"' : ''} data-op="pick ${o.uci}">${esc(san)}</button></td><td>${o.line ? formatLine(o.line) : '–'}</td><td>${st ? `${Math.round(st.share * 100) || '<1'}%` : 'rare'}</td><td>${st ? `${Math.round(100 * (color === 'w' ? st.white : 1 - st.white))}%` : '–'}</td><td>${you ? '<span class="dim">You</span>' : ''}</td></tr>`;
  }).join('');
  return `<div class="bubble"><h2>${esc(verdict)}</h2><p>${s.judged ? 'Click the move you want to save. The program then answers it.' : 'Stockfish is looking at it.'}</p><div class="row"><button data-op="again">Try another move</button><button data-op="finish">Stop</button></div></div>
    ${rows ? `<table class="moves-table"><thead><tr><th>Save</th><th>Stockfish</th><th>Played</th><th>You score</th><th></th></tr></thead><tbody>${rows}</tbody></table><small>Stockfish’s numbers are from White’s side: ${color === 'w' ? 'higher is better for you' : 'lower is better for you'}.</small>` : ''}`;
}

/** Guided building: the program plays the opponent, five moves per line. */
function guideHtml() {
  const s = session!;
  const last = at ? line[at - 1] : undefined;
  const left = gapsAt(s.level, root).filter((g) => !s.skipped.has(keyOf(g.fen))).length;
  const rarer = LEVELS.findIndex((_, i) => i > s.level && gapsAt(i, root).some((g) => !s.skipped.has(keyOf(g.fen))));
  const stop = '<button data-op="finish">Stop</button>';
  const box = (title: string, text: string, buttons: string) => `<div class="bubble"><h2>${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ''}<div class="row">${buttons}</div></div>`;
  const main = s.state === 'check' ? checkHtml(s)
    : s.state === 'guess' ? box(last ? `${color === 'w' ? 'Black' : 'White'} played ${last.san}` : 'You start', 'What would you play? Try a move on the board, then you’ll see what Stockfish thinks.', `<button data-op="skip">Skip this one</button>${stop}`)
    : s.state === 'done' ? box('Your repertoire is filled out', `You have an answer to all the ${s.level ? 'fairly ' : ''}common moves${root.length ? ' from here' : ''}${s.skipped.size ? ', except the ones you skipped' : ''}.${rarer > 0 ? ' You can go on with rarer ones.' : ''}`, `${rarer > 0 ? `<button class="primary" data-op="rarer ${rarer}">Add rarer moves</button>` : ''}${stop}`)
    : s.state === 'end' ? box('Line saved', left ? 'Next up is a different line.' : 'That was the last common one.', `<button class="primary" data-op="nextbuild">${left ? 'Next line' : 'Go on'}</button>${stop}`)
    : box(last && last.color === color ? `${last.san} saved` : 'One moment…', '', stop);
  return `${main}
    <div><p>${esc(lineText(line.slice(0, at)))}</p><p class="dim">${esc(openingAt())}</p></div>
    ${s.state === 'done' ? '' : `<div><p class="dim">Move ${Math.min(LINE, s.count + (s.state === 'guess' || s.state === 'check' ? 1 : 0))} of ${LINE} in this line</p><progress max="${LINE}" value="${s.count}" aria-label="Moves in this line"></progress></div>`}
    <p class="dim">${!s.added ? '' : `${plural(s.added, 'move')} added`}${s.added && left ? ` · ${plural(left, 'common position')} left to answer` : ''}</p>`;
}

function buildHtml() {
  const card = mine() ? answer(cards(), fen()) : undefined;
  const cardSan = card && play(new Chess(fen()), card.move)?.san;
  const unsaved = line.slice(0, at).filter((m) => m.color === color && answer(cards(), m.before)?.move !== m.lan);
  const replaced = unsaved.map((m) => [answer(cards(), m.before)?.move, m] as const).filter(([old]) => old).map(([old, m]) => `${play(new Chess(m.before), old!)?.san} with ${m.san}`);
  const prior = at && !mine() ? line[at - 1] : undefined;
  const { lines } = unsaved.length ? { lines: [] } : saved(line.slice(0, at).map((m) => m.lan));
  const intro = !at && !saved().lines.length;
  const level = !at && !intro ? levelFor([]) : -1;
  const left = level < 0 ? 0 : gapsAt(level, []).length;
  return `
    ${intro ? `<div class="bubble"><h2>Build your ${colorName()} repertoire</h2><p>The program plays ${color === 'w' ? 'Black' : 'White'}. You try a move first, then see what Stockfish thinks and choose which move to save. After ${LINE} moves it goes on to a different line.</p><div class="row"><button class="primary" data-op="build" ${stats ? '' : 'disabled'}>Start building</button></div><small>You can also play moves for both sides on the board and save them yourself.</small></div>`
      : line.length ? `<div class="crumbs"><button data-op="to 0">Start</button>${line.map((m, i) => `<button data-op="to ${i + 1}" aria-current="${i + 1 === at}">${number(i)}${esc(m.san)}</button>`).join('')}<div class="dim">${esc(openingAt())}</div></div>` : ''}
    ${unsaved.length ? `<div class="row"><button class="primary" data-op="save">Save ${unsaved.length === 1 ? `${esc(unsaved[0].san)} as my move` : `my ${unsaved.length} moves`}</button></div>${replaced.length ? `<small>This replaces ${esc(replaced.join(', '))}.</small>` : ''}`
      : prior ? `<div class="row"><span class="ok">✓ ${esc(prior.san)} is saved as your move</span><button data-op="remove">Remove</button></div>` : ''}
    ${card ? `<div class="row"><span>You play</span><button class="primary" data-op="play ${card.move}">${esc(cardSan ?? '')}</button><button data-op="change" aria-expanded="${changing}">Other moves</button><button data-op="remove">Remove</button></div>` : ''}
    ${unsaved.length || intro ? '' : `<div class="row"><button ${at ? '' : 'class="primary"'} data-op="build" ${stats ? '' : 'disabled'}>${at ? 'Build from here' : 'Keep building'}</button>${lines.length ? `<button data-op="practise">Practise${at ? ' from here' : ''}</button>` : ''}${left ? `<small>${plural(left, 'common position')} left to answer</small>` : ''}</div>`}
    ${intro || (card && !changing) ? '' : movesHtml()}
    ${linesHtml(lines)}
    <div class="settings plain">${bandHtml()}</div>`;
}

function practiseHtml() {
  const t = saved(root);
  if (!t.spots.length) return `<div class="bubble"><h2>Nothing to practise yet</h2><p>Save some moves for ${colorName()} first.</p><button class="primary" data-op="tab build">Build your repertoire</button></div>`;
  const s = session;
  if (!s) {
    const where = sans(root);
    const due = t.spots.filter((p) => answer(cards(), p.fen)!.due <= Date.now()).length;
    return `${root.length ? `<div class="row"><span>Only <b>${esc(openingOf(where) || lineText(where))}</b> <small>${esc(lineText(where))}</small></span><button data-op="all">Practise everything</button></div>` : ''}
      <div class="bubble"><h2>Play the bot</h2><p>It plays a random line against you, and you answer with your saved moves.</p>
        <label class="check"><input type="checkbox" data-op="bot" ${anything ? 'checked' : ''} /> Also play moves I have no answer to, so I can learn one</label>
        <div class="row"><button class="primary" data-op="start bot">Play</button><span class="dim">${plural(t.lines.length, 'line')}</span></div></div>
      <div class="bubble"><h2>Random positions</h2><p>You get a position from your repertoire and play your move. ${due ? 'Moves you missed or haven’t practised lately come first.' : 'You’re up to date, but you can always practise more.'}</p>
        <div class="row"><button class="primary" data-op="start positions">Start</button><span class="dim">${plural(t.spots.length, 'position')}</span></div></div>
      <div class="settings plain">${bandHtml()}</div>`;
  }
  const last = at ? line[at - 1] : undefined;
  const best = play(new Chess(fen()), answer(cards(), fen())?.move ?? '')?.san;
  const theirs = last ? `${s.kind === 'bot' ? 'The bot' : 'They'} played ${last.san}` : 'You start';
  const stop = '<button data-op="finish">Stop</button>';
  const skip = s.kind === 'bot' ? '<button data-op="next">New line</button>' : '';
  const over = new Chess(fen()).isGameOver();
  const none = ['', '', stop];
  const [title, text, buttons] = ({
    guess: none, check: none, done: none,
    ask: [theirs, 'What do you play?', `<button data-op="reveal">Show me</button>${skip}${stop}`],
    show: [`Your move here is ${best}`, 'Play it on the board to go on.', skip + stop],
    right: ['Correct', `${last?.san} is your move.`, skip + stop],
    wait: ['The bot is thinking…', '', skip + stop],
    new: [theirs, 'You have no saved answer to this. Try a move.', skip + stop],
    try: [`Save ${last?.san} as your answer?`, 'The bot goes on when you have saved it.', `<button class="primary" data-op="keep">Save and go on</button><button data-op="retry">Try another</button>${stop}`],
    end: s.kind === 'positions'
      ? ['You’ve been through them all', `You remembered ${s.right} of ${s.asked} straight away.`, `<button class="primary" data-op="start positions">Go again</button>${stop}`]
      : [over ? 'The game is over' : 'End of the line', over ? '' : s.free ? 'The bot has no more moves here.' : `Your saved moves stop here.${s.pool.length ? '' : ' You’ve now played every line.'}`, `<button class="primary" data-op="next">${s.pool.length ? 'Next line' : 'Go again'}</button>${over || s.free ? '' : '<button data-op="further">Keep playing</button>'}${stop}`],
  } satisfies Record<Session['state'], string[]>)[s.state];
  return `<div class="bubble ${s.state}"><h2>${esc(title)}</h2><p>${esc(text)}</p><div class="row">${buttons}</div></div>
    ${s.asked ? `<p class="dim">${s.right} of ${s.asked} right${s.kind === 'positions' && s.queue.length ? ` · ${s.queue.length} left` : ''}</p>` : ''}
    <div><p>${esc(lineText(line.slice(0, at)))}</p><p class="dim">${esc(openingAt())}</p></div>
    ${s.state === 'new' ? movesHtml() : ''}`;
}

function gamesHtml() {
  const c = checked;
  const differs = c?.list.filter((g) => g.differs).length ?? 0;
  const row = (g: Checked, i: number) => `<button class="game" data-op="open ${i}"><span><b>${esc(g.title)}</b></span><span class="${g.differs ? 'todo' : 'dim'}">${g.differs ? 'Different' : 'New'}</span><small>${esc(g.text)}</small><small>${esc(g.detail)}</small></button>`;
  return `<form id="games-form"><label for="games-user">See where your chess.com games left your repertoire</label>
      <div class="row"><input id="games-user" autocomplete="off" spellcheck="false" placeholder="chess.com username" value="${esc(localStorage.getItem('user') ?? '')}" /><button class="primary" ${checking ? 'disabled' : ''}>${checking ? 'Checking…' : 'Check'}</button></div></form>
    <p class="error" role="alert"></p>
    ${c ? `<p>${c.games ? `Checked your last ${c.games} games. ${c.list.length ? `You played something other than your saved move in <b>${differs}</b>, and met something new in <b>${c.list.length - differs}</b>.` : 'None of them left a line you have saved.'}` : 'No standard games found.'}</p>
    ${c.list.map((g, i) => [g, i] as const).sort((a, b) => Number(b[0].differs) - Number(a[0].differs)).map(([g, i]) => row(g, i)).join('')}` : ''}`;
}

// ---------- events ----------
function act(op: string, arg: string) {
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
  else if (op === 'further') { session!.free = true; return void botTurn(); }
  else if (op === 'reveal') return reveal();
  else if (op === 'keep') { change(() => saveLine(cards(), color, line.slice(at - 1, at))); return void botTurn(); }
  else if (op === 'retry') { at--; line = line.slice(0, at); session!.state = 'new'; }
  else if (op === 'build') { root = here(); return startBuilding(); }
  else if (op === 'nextbuild') return nextBuild();
  else if (op === 'rarer') { session!.level = Number(arg); return nextBuild(); }
  else if (op === 'skip') { session!.skipped.add(keyOf(fen())); return nextBuild(); }
  else if (op === 'pick') return pick(arg);
  else if (op === 'again') { at--; line = line.slice(0, at); session!.state = 'guess'; }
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

export const openings = {
  init(h: Host) {
    host = h;
    onChange(() => { version++; memo.clear(); gapMemo.clear(); render(); });
    document.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLElement>('button[data-op]');
      if (active && b) { const [op, arg = ''] = b.dataset.op!.split(' '); act(op, arg); }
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
      }
    });
    document.addEventListener('submit', async (e) => {
      if ((e.target as Element).id !== 'games-form') return;
      e.preventDefault();
      const user = $<HTMLInputElement>('#games-user').value.trim();
      if (!user || checking) return;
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
  hide() { active = false; session = undefined; stopEngine(); },
  move(from: string, to: string) {
    const c = new Chess(fen());
    const m = play(c, from + to) ?? play(c, `${from}${to}q`);
    if (!m) return render();
    if (session) attempt(m); else playMove(m);
  },
  key(where: string) { if (tab === 'build' && !session && where !== 'flip') act('go', where); },
};
