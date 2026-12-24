import type { Api } from '@lichess-org/chessground/api';
import type { DrawShape } from '@lichess-org/chessground/draw';
import type { Key } from '@lichess-org/chessground/types';
import { Chess, type Color, type Move } from 'chess.js';
import { ChessComGames } from '../import';
import { browserTransport, EnginePool, loadNetwork } from '../review/engine';
import { parseGame } from '../review/game';
import { play } from '../review/material';
import { ep, formatLine, formatScore, lineEp } from '../review/score';
import type { PosEval } from '../review/types';
import { $, esc, legalDests, option } from '../ui/dom';
import { moveSound } from '../ui/sound';
import { answer, botMove, departure, keyOf, movesPlayed, practised, removeAnswer, saveLine, START, tree, type Spot, type Stats, type Tree } from './model';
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
/** Where practice starts: the moves to one part of the repertoire, or none for all of it. */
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
/** Stockfish's view of a position, or undefined if the user moved on or it could not run. */
async function evaluate(at: string): Promise<PosEval | undefined> {
  const c = new Chess(at);
  if (evals.has(at) || c.isGameOver()) return evals.get(at);
  try {
    pool ??= loadNetwork('lite').then((wasm) => new EnginePool(1, () => browserTransport('lite', wasm)));
    // Only the position the user stays on is worth the work.
    await new Promise((r) => setTimeout(r, 150));
    if (!active || at !== fen()) return;
    evals.set(at, await (await pool).analyse({ startFen: at, moves: [], turn: c.turn(), depth: 16 }, true));
  } catch { pool = undefined; }
  return evals.get(at);
}
/** Whether hints may show: always while building, and in practice only where there is nothing to remember. */
const hints = () => tab === 'build' || (tab === 'practise' && (session?.state === 'new' || session?.state === 'try'));
async function think() {
  const at = fen();
  if (!evals.has(at) && (await evaluate(at)) && active && hints() && at === fen()) render();
}
function stopEngine() {
  void pool?.then((p) => p.close(), () => {});
  pool = undefined;
}

// ---------- practice ----------
interface Session {
  kind: 'positions' | 'bot';
  /**
   * ask: waiting for the saved move. show: the saved move is shown and has to be played. right: it was correct.
   * wait: the bot is choosing. new: no saved answer here, the user picks one. try: the user picked one, not saved yet. end: nothing left.
   */
  state: 'ask' | 'show' | 'right' | 'wait' | 'new' | 'try' | 'end';
  asked: number;
  right: number;
  missed: Set<string>;
  /** Positions still to come. */
  queue: Spot[];
  /** Lines the bot hasn't played yet, the one it is playing, and whether it now goes beyond saved lines. */
  pool: string[][];
  target: string[];
  free: boolean;
}
let session: Session | undefined;

function shuffle<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}
const begin = (kind: Session['kind']) => { session = { kind, state: 'wait', asked: 0, right: 0, missed: new Set(), queue: [], pool: [], target: [], free: false }; return session; };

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
  setLine(spot.line);
  // Start one move back, so the opponent's move is seen being played.
  if (at) {
    host.ground.set({ animation: { enabled: false } });
    host.ground.set({ fen: line[at - 1].before });
    host.ground.set({ animation: { enabled: true } });
  }
  render();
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
    <div class="body openings">${problem ? `<p class="error">${problem}</p>` : ''}${tab === 'build' ? buildHtml() : tab === 'practise' ? practiseHtml() : gamesHtml()}</div>
    ${tab === 'build' ? `<footer>
      <button data-op="go start" aria-label="First move" title="First move (↑)">⏮</button><button data-op="go prev" aria-label="Previous move" title="Previous move (←)">◀</button>
      <button data-op="go next" aria-label="Next move" title="Next move (→)">▶</button><button data-op="go end" aria-label="Last move" title="Last move (↓)">⏭</button></footer>` : ''}`;
  renderBoard();
  if (hints()) void think();
}

function renderBoard() {
  const c = new Chess(fen());
  const turn = c.turn() === 'w' ? 'white' : 'black';
  const asking = tab === 'practise' && !!session && ['ask', 'show', 'new'].includes(session.state);
  const free = tab === 'build' || asking;
  const shapes: DrawShape[] = [];
  const card = mine() ? answer(cards(), fen()) : undefined;
  if (card && (tab === 'build' || (asking && session!.state === 'show'))) shapes.push({ orig: card.move.slice(0, 2) as Key, dest: card.move.slice(2, 4) as Key, brush: 'green' });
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
  return `<div class="saved"><div class="row"><b>${at ? `${plural(lines.length, 'saved line')} from here` : `Your ${colorName()} repertoire · ${plural(lines.length, 'line')}`}</b><button data-op="practise">${at ? 'Practise from here' : 'Practise'}</button></div>
    ${lines.slice(0, SHOWN).map(row).join('')}${lines.length > SHOWN ? `<small>${lines.length - SHOWN} more. Play a move to see fewer lines.</small>` : ''}</div>`;
}

function buildHtml() {
  const card = mine() ? answer(cards(), fen()) : undefined;
  const cardSan = card && play(new Chess(fen()), card.move)?.san;
  const unsaved = line.slice(0, at).filter((m) => m.color === color && answer(cards(), m.before)?.move !== m.lan);
  const replaced = unsaved.map((m) => [answer(cards(), m.before)?.move, m] as const).filter(([old]) => old).map(([old, m]) => `${play(new Chess(m.before), old!)?.san} with ${m.san}`);
  const prior = at && !mine() ? line[at - 1] : undefined;
  const { lines } = unsaved.length ? { lines: [] } : saved(line.slice(0, at).map((m) => m.lan));
  const intro = !at && !saved().lines.length;
  return `
    ${intro ? `<div class="bubble"><h2>Build your ${colorName()} repertoire</h2><p>${color === 'w' ? 'Play your first move on the board.' : 'Play White’s first move on the board, then your answer.'} Keep going, playing both sides, and press Save. Then go back and add your answers to the opponent’s other moves.</p></div>`
      : line.length ? `<div class="crumbs"><button data-op="to 0">Start</button>${line.map((m, i) => `<button data-op="to ${i + 1}" aria-current="${i + 1 === at}">${number(i)}${esc(m.san)}</button>`).join('')}<div class="dim">${esc(openingAt())}</div></div>` : ''}
    ${unsaved.length ? `<div class="row"><button class="primary" data-op="save">Save ${unsaved.length === 1 ? `${esc(unsaved[0].san)} as my move` : `my ${unsaved.length} moves`}</button></div>${replaced.length ? `<small>This replaces ${esc(replaced.join(', '))}.</small>` : ''}`
      : prior ? `<div class="row"><span class="ok">✓ ${esc(prior.san)} is saved as your move</span><button data-op="remove">Remove</button></div>` : ''}
    ${card ? `<div class="row"><span>You play</span><button class="primary" data-op="play ${card.move}">${esc(cardSan ?? '')}</button><button data-op="change" aria-expanded="${changing}">Other moves</button><button data-op="remove">Remove</button></div>` : ''}
    ${card && !changing ? '' : movesHtml()}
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
  const [title, text, buttons] = ({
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
  } else if (op === 'practise') { root = line.slice(0, at).map((m) => m.lan); tab = 'practise'; }
  else if (op === 'all') { root = []; setLine(root); }
  else if (op === 'start') { if (arg === 'bot') { begin('bot'); return nextLine(); } return startPositions(); }
  else if (op === 'next') return nextLine();
  else if (op === 'further') { session!.free = true; return void botTurn(); }
  else if (op === 'reveal') return reveal();
  else if (op === 'keep') { change(() => saveLine(cards(), color, line.slice(at - 1, at))); return void botTurn(); }
  else if (op === 'retry') { at--; line = line.slice(0, at); session!.state = 'new'; }
  else if (op === 'finish') { session = undefined; setLine(root); }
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
    onChange(() => { version++; memo.clear(); render(); });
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
    if (tab === 'practise') attempt(m); else playMove(m);
  },
  key(where: string) { if (tab === 'build' && where !== 'flip') act('go', where); },
};
