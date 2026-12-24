import type { Api } from '@lichess-org/chessground/api';
import type { DrawShape } from '@lichess-org/chessground/draw';
import type { Key } from '@lichess-org/chessground/types';
import { Chess, type Color, type Move } from 'chess.js';
import { ChessComGames } from '../import';
import { browserTransport, EnginePool, loadNetwork } from '../review/engine';
import { parseGame } from '../review/game';
import { play } from '../review/material';
import { ep, formatLine, formatScore } from '../review/score';
import type { PosEval } from '../review/types';
import { $, esc, legalDests, option } from '../ui/dom';
import { moveSound } from '../ui/sound';
import { answer, departure, INTERVALS, keyOf, movesPlayed, practised, removeAnswer, saveLine, START, walk, type Spot, type Stats, type Walk } from './model';
import { onChange, repertoire, setRepertoire } from './store';

interface Host { ground: Api; setEvalBar(white: number, text: string): void }
let host: Host;
let active = false;

const BANDS = ['Below 800', '800–1200', '1200–1600', '1600–2000', 'Above 2000'];
const GOALS = [25, 50, 100, 200];
const read = (key: string, allowed: number[], otherwise: number) => { const n = Number(localStorage.getItem(key) ?? NaN); return allowed.includes(n) ? n : otherwise; };

// ---------- state ----------
let tab: 'build' | 'practise' | 'games' = 'build';
let color: Color = localStorage.getItem('openings-color') === 'b' ? 'b' : 'w';
let band = read('openings-band', BANDS.map((_, i) => i), 1);
/** Prepare for positions met in at least one of this many games. */
let goal = read('openings-goal', GOALS, 50);
let line: Move[] = [];
let at = 0;
let stats: Stats | undefined;
let problem = '';
let names: Record<string, string> = {};
const loaded = new Map<number, Stats>();

const fen = () => (at ? line[at - 1].after : START);
const cards = () => repertoire()[color];
const mine = () => fen().split(' ')[1] === color;

let memo: { key: string; walk: Walk } | undefined;
let version = 0;
function tree(): Walk {
  const key = `${version} ${color} ${band} ${goal} ${!!stats}`;
  if (memo?.key !== key) memo = { key, walk: walk(cards(), color, stats ?? {}, 1 / goal) };
  return memo.walk;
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
async function think() {
  const at = fen();
  const c = new Chess(at);
  if (evals.has(at) || c.isGameOver()) return;
  try {
    pool ??= loadNetwork('lite').then((wasm) => new EnginePool(1, () => browserTransport('lite', wasm)));
    // Only the position the user stays on is worth the work.
    await new Promise((r) => setTimeout(r, 150));
    if (!active || at !== fen()) return;
    evals.set(at, await (await pool).analyse({ startFen: at, moves: [], turn: c.turn(), depth: 16 }, true));
  } catch { pool = undefined; return; }
  if (active && tab === 'build' && at === fen()) render();
}
function stopEngine() {
  void pool?.then((p) => p.close(), () => {});
  pool = undefined;
}

// ---------- practice ----------
interface Session { queue: Spot[]; total: number; right: number; missed: Set<string>; state: 'ask' | 'show' | 'right' }
let session: Session | undefined;
const byLine = (a: Spot, b: Spot) => (a.line.join(' ') < b.line.join(' ') ? -1 : 1);
const dueNow = () => tree().prepared.filter((p) => p.card.due <= Date.now());

function startPractice(all = false) {
  const queue = (all ? [...tree().prepared] : dueNow()).sort(byLine);
  session = { queue, total: queue.length, right: 0, missed: new Set(), state: 'ask' };
  ask();
}

/** Shows the opponent's last move on the board, then waits for the answer. */
function ask() {
  const spot = session?.queue[0];
  if (!spot) return render();
  session!.state = 'ask';
  setLine(spot.line);
  if (at) {
    const last = line[at - 1];
    host.ground.set({ animation: { enabled: false } });
    host.ground.set({ fen: last.before });
    host.ground.set({ animation: { enabled: true } });
  }
  render();
}

function grade(remembered: boolean) {
  const key = keyOf(session!.queue[0].fen);
  if (session!.missed.has(key) && !remembered) return;
  const card = cards()[key];
  if (!card) return;
  if (!remembered) session!.missed.add(key);
  change(() => { cards()[key] = practised(card, remembered); });
}

function attempt(m: Move) {
  const s = session!;
  const spot = s.queue[0];
  const card = answer(cards(), spot.fen);
  if (card && m.lan !== card.move) {
    grade(false);
    s.state = 'show';
    return render();
  }
  // Moves that needed help come back at the end of the session.
  const helped = s.state === 'show';
  if (!helped) { grade(true); if (!s.missed.has(keyOf(spot.fen))) s.right++; }
  s.queue.shift();
  if (helped) s.queue.push(spot);
  line = [...line.slice(0, at), m];
  at++;
  s.state = 'right';
  render();
  setTimeout(() => { if (active && session === s && s.state === 'right') ask(); }, 650);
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

function playMove(m: Move) {
  if (line[at]?.lan !== m.lan) line = [...line.slice(0, at), m];
  at++;
  moveSound(!!m.captured, /[+#]$/.test(m.san));
  render();
}

function choose(c: Color) {
  color = c;
  localStorage.setItem('openings-color', c);
  session = undefined;
  line = [];
  at = 0;
}

// ---------- rendering ----------
const often = (chance: number) => (chance >= 0.5 ? `${Math.round(chance * 100)}% of games` : `1 in ${Math.round(1 / chance)} games`);
const number = (i: number) => (i % 2 === 0 ? `${i / 2 + 1}.` : '');
const lineText = (moves: Move[]) => moves.map((m, i) => `${number(i)}${number(i) ? ' ' : ''}${m.san}`).join(' ');
const sans = (ucis: string[]) => { const c = new Chess(); return ucis.map((u) => play(c, u)!).filter(Boolean); };
const openingAt = () => { for (let i = at; i > 0; i--) { const n = names[keyOf(line[i - 1].after)]; if (n) return n.slice(4); } return at ? '' : 'Starting position'; };

function render() {
  if (!active) return;
  const due = dueNow().length;
  $('#panel').innerHTML = `
    <header><div class="seg" role="group" aria-label="Your colour">${(['w', 'b'] as const).map((c) => `<button data-op="color ${c}" aria-pressed="${c === color}">${c === 'w' ? 'White' : 'Black'}</button>`).join('')}</div>
      <nav>${([['build', 'Build'], ['practise', `Practise${due ? ` <b class="count">${due}</b>` : ''}`], ['games', 'Games']] as const).map(([t, label]) => `<button data-op="tab ${t}" aria-pressed="${t === tab}">${label}</button>`).join('')}</nav></header>
    <div class="body openings">${problem ? `<p class="error">${problem}</p>` : ''}${tab === 'build' ? buildHtml() : tab === 'practise' ? practiseHtml() : gamesHtml()}</div>
    ${tab === 'build' ? `<footer>
      <button data-op="go start" aria-label="First move" title="First move (↑)">⏮</button><button data-op="go prev" aria-label="Previous move" title="Previous move (←)">◀</button>
      <button data-op="go next" aria-label="Next move" title="Next move (→)">▶</button><button data-op="go end" aria-label="Last move" title="Last move (↓)">⏭</button></footer>` : ''}`;
  renderBoard();
  if (tab === 'build') void think();
}

function renderBoard() {
  const c = new Chess(fen());
  const turn = c.turn() === 'w' ? 'white' : 'black';
  const asking = tab === 'practise' && !!session?.queue.length && session.state !== 'right';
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
  const e = tab === 'build' ? evals.get(c.fen()) : undefined;
  host.setEvalBar(e ? ep(e, c.turn(), 'w') : 0.5, e ? formatScore(e, c.turn()) : '');
}

const settingsHtml = () => `<div class="settings plain">
    <label>Opponents rated <select data-op="band">${BANDS.map((b, i) => option(String(i), b, String(band))).join('')}</select></label>
    <label>Prepare for what I meet in <select data-op="goal">${GOALS.map((g) => option(String(g), `1 in ${g} games`, String(goal))).join('')}</select></label></div>`;

function buildHtml() {
  const t = tree();
  const gap = t.gaps[0];
  const pct = Math.floor(t.coverage * 100);
  const c = new Chess(fen());
  const { games, moves } = movesPlayed(stats ?? {}, fen());
  const card = mine() ? answer(cards(), fen()) : undefined;
  const unsaved = line.slice(0, at).filter((m) => m.color === color && answer(cards(), m.before)?.move !== m.lan);
  const replaced = unsaved.map((m) => [answer(cards(), m.before)?.move, m] as const).filter(([old]) => old).map(([old, m]) => `${play(new Chess(m.before), old!)?.san} with ${m.san}`);
  const prior = at && !mine() ? line[at - 1] : undefined;
  const rows = [...moves];
  // A saved answer is always listed, even if hardly anyone plays it.
  if (card && !rows.some((m) => m.uci === card.move)) rows.unshift({ uci: card.move, games: 0, share: 0, white: NaN });
  const table = rows.slice(0, 8).map((m) => {
    const mv = play(new Chess(fen()), m.uci);
    if (!mv) return '';
    const score = Number.isNaN(m.white) ? '' : `${Math.round(100 * (color === 'w' ? m.white : 1 - m.white))}%`;
    const state = mine() ? (card?.move === m.uci ? '<span class="ok">Your move</span>' : '') : answer(cards(), mv.after) ? '<span class="ok">✓ Ready</span>' : m.share >= 0.05 ? '<span class="todo">No answer</span>' : '';
    return `<tr><td><button data-op="play ${m.uci}">${esc(mv.san)}</button></td><td><i class="bar" style="width:${Math.max(2, m.share * 70)}px"></i>${m.share ? `${Math.round(m.share * 100) || '<1'}%` : '–'}</td><td>${score}</td><td>${state}</td></tr>`;
  }).join('');
  const e = evals.get(fen());
  const engine = e ? e.lines.map((l) => { const mv = play(new Chess(fen()), l.pv[0]); return mv ? `<button data-op="play ${l.pv[0]}">${esc(mv.san)} <b>${formatLine(l)}</b></button>` : ''; }).join('') : '<span class="dim">thinking…</span>';
  return `
    <div class="cover"><div><b>${pct}% prepared</b> as ${color === 'w' ? 'White' : 'Black'}<span class="dim"> · ${t.prepared.length} ${t.prepared.length === 1 ? 'move' : 'moves'} saved</span></div><progress max="100" value="${pct}" aria-label="Prepared"></progress>
      ${!stats ? '<span class="dim">Loading move statistics…</span>' : gap ? `<button class="gapbtn" data-op="gap"><span>${gap.line.length ? 'Biggest gap' : 'Start here'}</span><b>${gap.line.length ? esc(lineText(sans(gap.line))) : 'Choose your first move'}</b>${gap.line.length ? `<small>${often(gap.chance)}</small>` : ''}</button>` : '<span class="ok">No gaps left at this level. Raise the goal below to go deeper.</span>'}</div>
    <div class="crumbs">${line.length ? `<button data-op="to 0">Start</button>${line.map((m, i) => `<button data-op="to ${i + 1}" aria-current="${i + 1 === at}">${number(i)}${esc(m.san)}</button>`).join('')}` : ''}<div class="dim">${esc(openingAt())}</div></div>
    ${unsaved.length ? `<div class="row"><button class="primary" data-op="save">Save ${unsaved.length === 1 ? 'this move' : `these ${unsaved.length} moves`}</button></div>${replaced.length ? `<small>This replaces ${esc(replaced.join(', '))}.</small>` : ''}` : prior ? `<div class="row"><span class="ok">✓ ${esc(prior.san)} is in your repertoire</span><button data-op="remove">Remove it</button></div>` : ''}
    ${c.isGameOver() ? '<p>The game is over here.</p>' : `<table class="moves-table"><thead><tr><th>${mine() ? 'Your options' : 'They play'}</th><th>How often</th><th>You score</th><th></th></tr></thead><tbody>${table}</tbody></table>
    ${stats && !games ? '<p class="dim">Too few games reach this position for statistics. You can still play any move on the board.</p>' : ''}
    <div class="engine"><span class="dim">Stockfish likes</span>${engine}</div>`}
    ${settingsHtml()}
    ${games ? `<small>Based on ${games.toLocaleString('en')} rated chess.com blitz and rapid games in this position.</small>` : ''}`;
}

function practiseHtml() {
  const t = tree();
  if (!t.prepared.length) return `<div class="bubble"><h2>Nothing to practise yet</h2><p>Save some moves for ${color === 'w' ? 'White' : 'Black'} first.</p><button class="primary" data-op="tab build">Build your repertoire</button></div>`;
  const s = session;
  if (!s) {
    const due = dueNow().length;
    const next = Math.min(...t.prepared.map((p) => p.card.due));
    return `<div class="bubble"><h2>${due ? `${due} ${due === 1 ? 'move' : 'moves'} to practise` : 'All caught up'}</h2>
      <p>${due ? 'Play your saved move in each position. Moves you remember come back after longer and longer breaks.' : `Next practice ${whenText(next)}.`}</p>
      <div class="row">${due ? '<button class="primary" data-op="start">Start</button>' : ''}<button data-op="start all">Practise all ${t.prepared.length}</button></div></div>
      <table class="report"><tbody>${ladder(t).map(([label, n]) => `<tr><th>${label}</th><td>${n}</td></tr>`).join('')}</tbody></table>`;
  }
  const spot = s.queue[0];
  if (!spot) return `<div class="bubble"><h2>Practice done</h2><p>You remembered ${s.right} of ${s.total} ${s.total === 1 ? 'move' : 'moves'} on the first try.${s.missed.size ? ' The ones you missed will come back sooner.' : ''}</p><div class="row"><button class="primary" data-op="finish">Done</button></div></div>`;
  const last = at ? line[at - 1] : undefined;
  const card = answer(cards(), spot.fen);
  const best = card && play(new Chess(spot.fen), card.move)?.san;
  const say = s.state === 'right' ? ['Correct', `${last?.san} is your move.`] : s.state === 'show' ? [`Your move here is ${best}`, 'Play it on the board to go on. It will come back at the end.'] : [last ? `They played ${last.san}` : 'You start', 'What do you play?'];
  return `<progress max="${s.total}" value="${s.total - new Set(s.queue.map((q) => keyOf(q.fen))).size}" aria-label="Practice progress"></progress>
    <div class="bubble ${s.state}"><h2>${esc(say[0])}</h2><p>${esc(say[1])}</p><div class="row">${s.state === 'ask' ? '<button data-op="reveal">Show me</button>' : ''}<button data-op="finish">Stop</button></div></div>
    <p class="dim">${esc(openingAt())}</p><p>${esc(lineText(line.slice(0, at)))}</p>`;
}

const whenText = (due: number) => { const h = (due - Date.now()) / 3_600_000; return h < 1 ? 'within the hour' : h < 24 ? `in ${Math.round(h)} hours` : `in ${Math.round(h / 24)} ${Math.round(h / 24) === 1 ? 'day' : 'days'}`; };
const ladder = (t: Walk): [string, number][] => {
  const n = (from: number, to: number) => t.prepared.filter((p) => p.card.step >= from && p.card.step <= to).length;
  return [['New or differsten', n(0, 0)], ['Learning', n(1, 3)], ['Known well', n(4, INTERVALS.length)]];
};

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
    if (tab === 'practise') { line = []; at = 0; }
  } else if (op === 'go') at = arg === 'start' ? 0 : arg === 'end' ? line.length : Math.max(0, Math.min(line.length, at + (arg === 'next' ? 1 : -1)));
  else if (op === 'to') at = Number(arg);
  else if (op === 'play') return playMove(play(new Chess(fen()), arg)!);
  else if (op === 'gap') setLine(tree().gaps[0].line);
  else if (op === 'save') return change(() => saveLine(cards(), color, line.slice(0, at)));
  else if (op === 'remove') { const m = line[at - 1]; at--; line = line.slice(0, at); return change(() => removeAnswer(cards(), m.before)); }
  else if (op === 'start') return startPractice(arg === 'all');
  else if (op === 'reveal') { grade(false); session!.state = 'show'; }
  else if (op === 'finish') { session = undefined; line = []; at = 0; }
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
    onChange(() => { version++; render(); });
    document.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLElement>('button[data-op]');
      if (active && b) { const [op, arg = ''] = b.dataset.op!.split(' '); act(op, arg); }
    });
    document.addEventListener('change', (e) => {
      const t = e.target as HTMLSelectElement;
      if (!active || !['band', 'goal'].includes(t.dataset.op ?? '')) return;
      if (t.dataset.op === 'band') { band = Number(t.value); void loadStats(); } else goal = Number(t.value);
      localStorage.setItem(`openings-${t.dataset.op}`, t.value);
      render();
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
