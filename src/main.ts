import '@lichess-org/chessground/assets/chessground.base.css';
import '@lichess-org/chessground/assets/chessground.cburnett.css';
import './style.css';
import { Chessground } from '@lichess-org/chessground';
import type { Key } from '@lichess-org/chessground/types';
import type { DrawShape } from '@lichess-org/chessground/draw';
import { Chess, type Color } from 'chess.js';
import { findSaved, savedReviews, saveReview } from './history';
import { HOSTED, NeedsPlayer, parseLink } from './chesscom';
import { ChessComGames, fromText, isLink, summarize, type GameSummary } from './import';
import { accuracy, phases, type Phase } from './review/accuracy';
import { browserTransport, EnginePool, loadNetwork } from './review/engine';
import { explain, headline, LABEL, sanLine } from './review/explain';
import { isFen, makeNode, parseGame } from './review/game';
import { balance, play } from './review/material';
import { evaluate, openingName, reviewGame, reviewNode, type Book } from './review/review';
import { gameRating } from './review/rating';
import { ep, formatLine, formatScore } from './review/score';
import { CLASSES, type Game, type MoveClass, type Node } from './review/types';
import { DEPTHS, ENGINES, loadSettings, parseKey, reviewKey, storeSettings, workerCount, WORKERS } from './settings';
import { account } from './account';
import { bestDeparture, START } from './repertoire/model';
import { repertoire } from './repertoire/store';
import { openings } from './repertoire/view';
import { $, esc, legalDests, option } from './ui/dom';
import { badge, COLOR, icon } from './ui/icons';
import { moveSound, soundOn, toggleSound } from './ui/sound';

const playerName = (h: Record<string, string>, side: 'White' | 'Black') => (h[side] && h[side] !== '?' ? h[side] : side);
const turnOf = (n: Node) => n.fen.split(' ')[1] as Color;
/** Coloured in the move list and dotted on the graph. */
const MARKED_CLASSES: MoveClass[] = ['brilliant', 'great', 'inaccuracy', 'mistake', 'miss', 'blunder'];
/** Where "Next key move" stops. Inaccuracies are too small and too many. */
const KEY_CLASSES: MoveClass[] = ['brilliant', 'great', 'mistake', 'miss', 'blunder'];
const RETRY_CLASSES: MoveClass[] = ['inaccuracy', 'mistake', 'miss', 'blunder'];
const OK_CLASSES: MoveClass[] = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'forced'];

// ---------- state ----------
let book: Book = {};
let pool: Promise<EnginePool> | undefined;
let poolKey = '';
let settings = loadSettings();
let game: Game | undefined;
let tab: 'report' | 'moves' = 'report';
let ply = 0;
/** A side line being explored: `nodes` continue from mainline position `base`; `at` of them are played. */
let side: { base: number; nodes: Node[]; at: number } | undefined;
/** Set while the user looks for a better move than the one played at this ply. */
let retry: number | undefined;
let orientation: 'white' | 'black' = 'white';
/** Whose moves "Next key move" stops at. Known from the chess.com username, otherwise both until the user picks. */
let whose: Color | 'both' = 'both';
let source: ChessComGames | undefined;
let found: GameSummary[] = [];
/** Bumped whenever a new game is opened so late results of the old one are dropped. */
let session = 0;
type Page = 'review' | 'openings' | 'account';
let page: Page = 'review';

const path = (): Node[] => (side ? [...game!.nodes.slice(0, side.base + 1), ...side.nodes.slice(0, side.at)] : game!.nodes.slice(0, ply + 1));
const current = (): Node => path().at(-1)!;
/** A FEN: one position and no moves, so there is no report or graph. */
const isPosition = () => game!.nodes.length === 1;
/** Whether the open game has been analysed. */
const reviewed = () => !!game && (isPosition() ? !!game.nodes[0].eval : !!game.nodes.at(-1)!.review);
/** A retry attempt that didn't work: the answer must stay hidden. */
const failedTry = () => !!side && retry !== undefined && side.at === 1 && !!current().review && !OK_CLASSES.includes(current().review!.cls);

// ---------- layout ----------
$('#app').innerHTML = `
  <nav id="site"><a href="#review">Review</a><a href="#openings">Openings</a><a href="#account">Log in</a></nav>
  <main>
    <section class="board-col">
      <div class="player" id="top"></div>
      <div class="board-row"><div id="evalbar"><div></div><span></span></div><div id="board"></div></div>
      <div class="player" id="bottom"></div>
    </section>
    <aside id="panel"></aside>
  </main>`;

const ground = Chessground($('#board'), {
  coordinates: true,
  coordinatesOnSquares: false,
  highlight: { lastMove: false, check: true },
  animation: { duration: 180 },
  movable: { free: false, color: undefined, showDests: true, events: { after: (from, to) => (page === 'openings' ? openings.move(from, to) : userMove(from, to)) } },
  premovable: { enabled: false },
});

// ---------- import screen ----------
function showImport(error = '') {
  session++;
  closePool();
  game = side = retry = undefined;
  orientation = 'white';
  ground.set({ fen: 'start', orientation, movable: { color: undefined }, highlight: { custom: new Map() }, drawable: { autoShapes: [] }, check: false });
  $('#top').innerHTML = $('#bottom').innerHTML = '';
  setEvalBar(0.5, '');
  $('#panel').innerHTML = `
    <header><h1>Game Review</h1></header>
    <div class="body import">
      <form id="pgn-form">
        <label for="pgn">Paste a chess.com game link or a FEN</label>
        <textarea id="pgn" rows="3" spellcheck="false" placeholder="https://www.chess.com/game/live/…"></textarea>
        <small>Lichess links and PGNs work too. For several positions, put one FEN on each line.</small>
        <div class="row"><button class="primary">Review</button><label class="file">Open file<input type="file" id="file" accept=".pgn,.fen,.txt" /></label></div>
      </form>
      <p class="error" role="alert">${esc(error)}</p>
      <form id="user-form">
        <label for="user">Or find your games by chess.com username</label>
        <div class="row"><input id="user" autocomplete="off" spellcheck="false" value="${esc(localStorage.getItem('user') ?? '')}" /><button>Find games</button></div>
      </form>
      <fieldset class="settings"><legend>Analysis</legend>
        <label>Engine <select id="engine">${Object.entries(ENGINES).map(([k, e]) => option(k, e.label, settings.engine)).join('')}</select></label>
        <label>Depth <select id="depth">${Object.entries(DEPTHS).map(([d, name]) => option(d, `${d} (${name})`, String(settings.depth))).join('')}</select></label>
        <label>Engines at once <select id="workers">${WORKERS.map((n) => option(String(n), n ? String(n) : `Automatic (${workerCount({ ...settings, workers: 0 })})`, String(settings.workers))).join('')}</select></label>
        <small>${ENGINES[settings.engine].note}${settings.depth > 20 ? ' Great depth takes much longer and usually changes little.' : ''}${workerCount(settings) > 4 && settings.engine !== 'lite' ? ' Each engine needs about 400 MB of memory.' : ''}</small>
      </fieldset>
      <div id="found"></div>
      <small class="about">Not affiliated with chess.com or Lichess. Games are analysed on your own device.${import.meta.env.VITE_REPO ? ` <a href="${import.meta.env.VITE_REPO}">Source code</a>` : ''}</small>
    </div>`;
  renderFound();
}

const gameButton = (g: GameSummary, attr: string) => `
    <button class="game" ${attr}>
      ${g.toMove ? `<span><b>Position</b>, ${g.toMove} to move</span><span class="res"></span>` : `<span><b>${esc(g.white)}</b> vs <b>${esc(g.black)}</b></span><span class="res">${esc(g.result)}</span>`}<small>${esc(g.detail)}</small>
    </button>`;

function renderFound() {
  const el = $('#found');
  if (!el) return;
  if (!found.length) {
    const saved = savedReviews();
    el.innerHTML = saved.length ? `<h2>Recent reviews</h2>${saved.map((s, i) => gameButton(summarize(s.pgn, `Reviewed ${new Date(s.when).toLocaleDateString()}`), `data-saved="${i}"`)).join('')}` : '';
    return;
  }
  el.innerHTML = found.map((g, i) => gameButton(g, `data-open="${i}"`)).join('') + (source?.hasMore ? '<button data-more>Load older games</button>' : '');
}

async function guarded(work: () => Promise<void>) {
  const err = $('.error');
  err.textContent = '';
  document.body.classList.add('busy');
  try { await work(); } catch (e) {
    err.textContent = (e as Error).message;
    if (e instanceof NeedsPlayer) $<HTMLInputElement>('#user')?.select();
  } finally { document.body.classList.remove('busy'); }
}

const loadText = (text: string, player?: string) => guarded(async () => {
  const games = await fromText(text, player);
  if (games.length === 1) return open(games[0]);
  source = undefined;
  found = games;
  renderFound();
});

const loadMore = () => guarded(async () => {
  const s = source!;
  const list = await s.more();
  if (s !== source) return;
  found = [...found, ...list];
  if (!found.length) throw new Error(`“${s.user}” has no standard chess games.`);
  renderFound();
});

// ---------- analysis ----------
function closePool() {
  void pool?.then((p) => p.close(), () => {});
  pool = undefined;
}

/** Starts Stockfish, or returns the engines already running with the chosen settings. */
function engines(): Promise<EnginePool> {
  const count = workerCount(settings);
  const key = `${settings.engine} ${count}`;
  if (pool && poolKey === key) return pool;
  closePool();
  const { file } = ENGINES[settings.engine];
  poolKey = key;
  const starting = loadNetwork(file).then((wasm) => new EnginePool(count, () => browserTransport(file, wasm)));
  starting.catch(() => { if (pool === starting) pool = undefined; });
  return (pool = starting);
}

async function open(g: GameSummary) {
  const parsed = parseGame(g.pgn);
  const mine = ++session;
  const user = localStorage.getItem('user')?.toLowerCase();
  const plays = (name: 'White' | 'Black') => !!user && parsed.headers[name]?.toLowerCase() === user;
  orientation = plays('Black') ? 'black' : 'white';
  whose = plays('White') ? 'w' : plays('Black') ? 'b' : 'both';
  game = parsed;
  side = retry = undefined;
  ply = game.nodes.length - 1;
  tab = isPosition() ? 'moves' : 'report';
  if (isPosition()) orientation = turnOf(game.nodes[0]) === 'w' ? 'white' : 'black';
  $('#panel').innerHTML = `
    <header><h1>Analysing…</h1><button data-new class="new">New game</button></header>
    <div class="body progress"><progress max="1" value="0"></progress><p>Starting Stockfish</p></div>`;
  renderBoard();
  try {
    if (!Object.keys(book).length) book = (await import('./data/openings.json')).default as Book;
    const found = findSaved(g.pgn, reviewKey(settings));
    const saved = found?.evals.length === parsed.nodes.length ? found : undefined;
    if (saved) parsed.nodes.forEach((n, i) => { n.eval = saved.evals[i]; });
    // A saved review needs no engine until the user explores a line.
    const running = saved ? undefined : await engines();
    if (mine !== session) return;
    const began = Date.now();
    const timeLeft = (done: number, total: number) => {
      const s = ((Date.now() - began) / done) * (total - done) / 1000;
      return done < 8 || s < 10 ? '' : s < 90 ? ` · about ${Math.round(s / 10) * 10} seconds left` : ` · about ${Math.round(s / 60)} minutes left`;
    };
    await reviewGame(parsed, settings.depth, running, book, (done, total) => {
      if (mine !== session) return;
      $<HTMLProgressElement>('progress').value = done / total;
      $('.progress p').textContent = `${done} of ${total} positions${timeLeft(done, total)}`;
    });
  } catch (e) {
    if (mine === session) showImport(`The analysis stopped: ${(e as Error).message}`);
    return;
  }
  if (mine !== session) return;
  saveReview(g.pgn, reviewKey(settings), parsed);
  renderReview();
}

/** Evaluates the explored position (and its parent) and grades the move. */
async function analyseSide() {
  const mine = session;
  const p = path();
  try {
    const running = await engines();
    await Promise.all([evaluate(p.slice(0, -1), game!.startFen, settings.depth, running, true), evaluate(p, game!.startFen, settings.depth, running, true)]);
  } catch (e) {
    if (mine === session && $('#coach')) $('#coach').innerHTML = `<div class="bubble"><p>${esc((e as Error).message)}</p><button data-leave>Back to game</button></div>`;
    return;
  }
  if (mine !== session) return;
  for (let i = 1; i < p.length; i++) reviewNode(p.slice(0, i + 1), book);
  if (current() === p.at(-1)) renderPosition();
}

function userMove(from: string, to: string) {
  const uci = from + to;
  const c = new Chess(current().fen);
  const m = play(c, uci) ?? play(c, `${uci}q`);
  if (!m) return renderPosition();
  addMoves([m.lan]);
}

/** Plays moves from the current position, following the game or the existing side line where they match. */
function addMoves(ucis: string[]) {
  for (const uci of ucis) {
    const next = side ? side.nodes[side.at] : game!.nodes[ply + 1];
    if (next?.move!.lan === uci && retry === undefined) {
      if (side) side.at++; else ply++;
      continue;
    }
    const at = current();
    const m = play(new Chess(at.fen), uci);
    if (!m) break;
    side ??= { base: ply, nodes: [], at: 0 };
    side.nodes = [...side.nodes.slice(0, side.at), makeNode(at.ply + 1, m)];
    side.at++;
  }
  tab = 'moves';
  renderReview();
  if (side) void analyseSide();
}

// ---------- navigation ----------
function goto(p: number) {
  side = retry = undefined;
  ply = Math.max(0, Math.min(game!.nodes.length - 1, p));
  renderReview();
}

function step(d: number) {
  if (!side) return goto(ply + d);
  if (side.at + d < 1) return goto(side.base);
  side.at = Math.min(side.nodes.length, side.at + d);
  renderReview();
  if (!current().review) void analyseSide();
}

function gotoNext(match: (n: Node) => boolean) {
  const all = game!.nodes.filter((n) => n.review && match(n));
  const n = all.find((x) => x.ply > ply) ?? all[0];
  if (!n) return;
  tab = 'moves';
  goto(n.ply);
}

function startRetry() {
  const p = current().ply;
  goto(p - 1);
  retry = p;
  renderReview();
}

// ---------- rendering ----------
function setEvalBar(whiteEp: number, label: string) {
  const bar = $('#evalbar');
  bar.classList.toggle('flipped', ground.state.orientation === 'black');
  $('#evalbar > div').style.height = `${Math.max(3, Math.min(97, whiteEp * 100))}%`;
  $('#evalbar > span').textContent = label.replace(/^[+-]/, '').replace(/(\.\d)\d$/, '$1');
  bar.classList.toggle('white-ahead', whiteEp >= 0.5);
  bar.title = label;
}

let sounded: Node | undefined;

function renderBoard() {
  const n = current();
  if (n !== sounded && n.move && tab === 'moves') moveSound(!!n.move.captured, /[+#]$/.test(n.move.san));
  sounded = n;
  const c = new Chess(n.fen);
  const cls = n.review?.cls;
  const shapes: DrawShape[] = [];
  const custom = new Map<Key, string>();
  if (n.move) {
    const tone = cls ? `hl hl-${cls}` : 'hl';
    custom.set(n.move.from, tone);
    custom.set(n.move.to, tone);
    if (cls) {
      // Keep the badge on the board when the square touches the top or right edge.
      const [f, r] = [n.move.to.charCodeAt(0) - 97, Number(n.move.to[1]) - 1];
      const [col, row] = orientation === 'white' ? [f, 7 - r] : [7 - f, r];
      shapes.push({ orig: n.move.to, customSvg: { html: badge(cls, col === 7 ? -22 : 0, row === 0 ? 22 : 0), center: 'orig' } });
    }
    const best = n.review?.best;
    if (best && best !== n.move.lan && !failedTry() && ['good', ...RETRY_CLASSES].includes(cls!)) shapes.push({ orig: best.slice(0, 2) as Key, dest: best.slice(2, 4) as Key, brush: 'green' });
  }
  const ready = !!n.eval || !!side;
  const turn = turnOf(n) === 'w' ? 'white' : 'black';
  ground.set({
    fen: n.fen, orientation, turnColor: turn, check: c.isCheck(),
    movable: { color: ready ? turn : undefined, dests: ready ? legalDests(c) : new Map() },
    highlight: { custom },
    drawable: { autoShapes: shapes },
  });
  renderPlayers(n);
  setEvalBar(n.eval ? ep(n.eval, turnOf(n), 'w') : 0.5, n.eval ? formatScore(n.eval, turnOf(n)) : '');
}

function renderPlayers(n: Node) {
  const h = game!.headers;
  const strip = (color: Color) => {
    const name = color === 'w' ? 'White' : 'Black';
    const elo = h[`${name}Elo`];
    const lead = balance(n.fen, color);
    const clock = path().findLast((x) => x.move?.color === color && x.clock)?.clock;
    return `<span class="chip ${color}"></span><b>${esc(playerName(h, name))}</b>${elo && /^\d+$/.test(elo) ? `<span class="dim">(${elo})</span>` : ''}${lead > 0 ? `<span class="dim">+${lead}</span>` : ''}${clock ? `<span class="clock">${esc(clock.replace(/^0:/, ''))}</span>` : ''}`;
  };
  $('#top').innerHTML = strip(orientation === 'white' ? 'b' : 'w');
  $('#bottom').innerHTML = strip(orientation === 'white' ? 'w' : 'b');
}

function renderReview() {
  if (page !== 'review') return;
  $('#panel').innerHTML = `
    <header><button data-new class="new" title="Review another game">New game</button>
      ${isPosition() ? '' : `<nav><button data-tab="report" aria-pressed="${tab === 'report'}">Report</button><button data-tab="moves" aria-pressed="${tab === 'moves'}">Moves</button></nav>`}</header>
    <div class="body">${tab === 'report' ? reportHtml() : '<div id="coach"></div><div id="lines"></div><div id="moves"></div>'}</div>
    ${tab === 'report' ? '<button class="primary wide" data-start>Start review</button>' : ''}
    ${isPosition() ? '' : whoseHtml() + graphHtml()}
    <footer>
      <button data-go="start" aria-label="First move" title="First move (↑)">⏮</button><button data-go="prev" aria-label="Previous move" title="Previous move (←)">◀</button>
      <button data-go="next" aria-label="Next move" title="Next move (→)">▶</button><button data-go="end" aria-label="Last move" title="Last move (↓)">⏭</button>
      <button data-go="flip" aria-label="Flip board" title="Flip board (F)">⇅</button>
      <button data-sound aria-pressed="${soundOn}" aria-label="Move sounds" title="Move sounds">${soundOn ? '🔊' : '🔇'}</button>
    </footer>`;
  if (tab === 'moves') $('#moves').innerHTML = movesHtml();
  renderPosition();
}

/** Refreshes everything that depends on the current position. */
function renderPosition() {
  if (page !== 'review') return;
  renderBoard();
  if (tab === 'moves') {
    $('#coach').innerHTML = coachHtml();
    $('#lines').innerHTML = linesHtml();
    if (side) $('#moves').innerHTML = movesHtml();
    const active = $('#moves .active');
    const box = $('#moves');
    if (active) box.scrollTop = active.offsetTop - box.offsetTop - box.clientHeight / 2;
  }
  if (!isPosition()) $('#cursor').style.left = `${(100 * (side ? side.base : ply)) / (game!.nodes.length - 1)}%`;
}

function reportHtml() {
  const g = game!;
  const h = g.headers;
  const count = (color: Color, cls: MoveClass) => g.nodes.filter((n) => n.move?.color === color && n.review?.cls === cls).length;
  const pct = (v: number | undefined) => (v === undefined ? '–' : v.toFixed(1));
  const phase = phases(g);
  const phaseRow = (p: Phase) => {
    const [w, b] = (['w', 'b'] as const).map((c) => accuracy(g, c, (n) => phase[n.ply] === p));
    return w === undefined && b === undefined ? '' : `<tr><th>${p[0].toUpperCase() + p.slice(1)}</th><td>${pct(w)}</td><td></td><td>${pct(b)}</td></tr>`;
  };
  const [wr, br] = [gameRating(g, 'w'), gameRating(g, 'b')];
  const ratingNote = !wr && !br ? '' : wr?.compared || br?.compared
    ? 'Game rating: how strong each side looked in this game, compared with typical games at their own rating. A rough guide, give or take 400 points.'
    : 'Game rating: estimated from the moves alone, because this game has no player ratings. Very rough, often 400 points off or more.';
  const opening = openingName(g.nodes);
  const ending = h.Termination && !/^normal$/i.test(h.Termination) ? h.Termination : (h.Result ?? '*').replace('1/2-1/2', '½-½');
  const left = whose === 'both' || g.startFen !== START ? undefined : bestDeparture(repertoire(), whose, g.nodes.slice(1).map((n) => n.move!));
  const leftText = !left ? '' : left.kind === 'forgot' ? `${left.named ? `“${left.named.name}”` : 'Your repertoire'} says ${left.saved} on move ${Math.floor(left.ply / 2) + 1}, but you played ${left.played}.` : `You followed ${left.named ? `“${left.named.name}”` : 'your repertoire'} until move ${Math.floor(left.ply / 2) + 1}.`;
  return `
    <table class="report">
      <thead><tr><th></th><td>${esc(playerName(h, 'White'))}</td><td></td><td>${esc(playerName(h, 'Black'))}</td></tr></thead>
      <tbody>
        <tr class="acc"><th>Accuracy</th><td><span class="w">${pct(accuracy(g, 'w'))}</span></td><td></td><td><span class="b">${pct(accuracy(g, 'b'))}</span></td></tr>
        ${ratingNote && `<tr class="acc" title="${ratingNote}"><th>Game rating</th><td><span class="w">${wr?.value ?? '–'}</span></td><td></td><td><span class="b">${br?.value ?? '–'}</span></td></tr>`}
        ${CLASSES.map((c) => {
          const cell = (color: Color) => { const n = count(color, c); return `<td>${n ? `<button data-jump="${color} ${c}" style="color:${COLOR[c]}" title="Show the next one">${n}</button>` : '<span class="dim">0</span>'}</td>`; };
          return `<tr><th>${LABEL[c]}</th>${cell('w')}<td>${icon(c)}</td>${cell('b')}</tr>`;
        }).join('')}
        <tr class="gap"><th>Accuracy by phase</th><td></td><td></td><td></td></tr>
        ${phaseRow('opening')}${phaseRow('middlegame')}${phaseRow('endgame')}
      </tbody>
    </table>
    <p class="dim">${opening ? `${esc(opening)}<br>` : ''}${leftText ? `${esc(leftText)}<br>` : ''}${esc(ending)}</p>
    ${ratingNote && `<small>${ratingNote}</small>`}`;
}

function coachHtml() {
  const n = current();
  const p = path();
  if (retry !== undefined && !side) return `<div class="bubble"><h2>Find a better move for ${turnOf(n) === 'w' ? 'White' : 'Black'}</h2><p>${esc(headline(game!.nodes[retry]))}. Play your move on the board.</p><div class="row"><button data-solution>Show solution</button><button data-leave>Cancel</button></div></div>`;
  if (isPosition() && !n.move) {
    const turn = turnOf(n) === 'w' ? 'White' : 'Black';
    const over = n.over === 'checkmate' ? `Checkmate. ${turn === 'White' ? 'Black' : 'White'} has won.` : n.over ? 'The game is over: a draw.' : '';
    return `<div class="bubble"><h2>${over ? 'Final position' : `${turn} to move`}<span class="score">${formatScore(n.eval, turnOf(n))}</span></h2><p>${over || 'The best moves are below. Play a move on the board, for either side, to see how good it is.'}</p></div>`;
  }
  if (!n.move) return `<div class="bubble"><h2>Starting position</h2><p>Step through the game with the arrow keys. You can also try your own moves on the board.</p>${nextKeyButton()}</div>`;
  if (!n.review) return '<div class="bubble"><h2>Thinking…</h2></div>';
  const r = n.review;
  const buttons: string[] = [];
  if (side) {
    if (failedTry()) buttons.push('<button class="primary" data-again>Try again</button>', '<button data-solution>Show solution</button>');
    buttons.push(`<button data-leave>Back to ${isPosition() ? 'position' : 'game'}</button>`);
  } else {
    if (RETRY_CLASSES.includes(r.cls)) buttons.push('<button data-retry>Retry</button>');
    if (r.best && r.best !== n.move.lan) buttons.push('<button data-best>Show best</button>');
    buttons.push(nextKeyButton());
  }
  const solved = side && retry !== undefined && side.at === 1 && OK_CLASSES.includes(r.cls);
  return `<div class="bubble">
    <h2>${icon(r.cls)}<span style="color:${COLOR[r.cls]}">${esc(headline(n))}</span><span class="score">${formatScore(n.eval, turnOf(n))}</span></h2>
    <p>${failedTry() ? 'Not quite. There is something better.' : `${solved ? 'That works! ' : ''}${esc(explain(n, p.at(-2)!))}`}</p><div class="row">${buttons.join('')}</div></div>`;
}

const isKeyMove = (n: Node) => !!n.review && KEY_CLASSES.includes(n.review.cls) && (whose === 'both' || n.move!.color === whose);
const nextKeyButton = () => (game!.nodes.some((n) => n.ply > ply && isKeyMove(n)) ? '<button class="primary" data-key>Next key move</button>' : '<span class="dim">No more key moves</span>');

const whoseHtml = () => `<div class="whose" role="group" aria-label="Key moves for"><span class="dim">Key moves for</span>${([['w', 'White'], ['b', 'Black'], ['both', 'Both']] as const).map(([v, label]) => `<button data-whose="${v}" aria-pressed="${whose === v}">${label}</button>`).join('')}</div>`;

function linesHtml() {
  const n = current();
  if (retry !== undefined && (!side || side.at === 1)) return ''; // no spoilers
  if (!n.eval) return '<div class="line dim">…</div>';
  return n.eval.lines.map((l, i) => `<div class="line"><b class="${(l.mate ?? l.cp ?? 0) < 0 ? 'b' : 'w'}">${formatLine(l)}</b> ${sanLine(n.fen, l.pv).map((m, j) => `<button data-line="${i} ${j}">${m.label}${m.label ? ' ' : ''}${esc(m.san)}</button>`).join(' ')}</div>`).join('');
}

const moveButton = (n: Node, attr: string, active: boolean) => `<button class="mv ${active ? 'active' : ''}" ${attr}>${n.review ? icon(n.review.cls) : '<i></i>'}<span ${n.review && MARKED_CLASSES.includes(n.review.cls) ? `style="color:${COLOR[n.review.cls]}"` : ''}>${esc(n.move!.san)}</span></button>`;
const moveNo = (n: Node) => Number(n.move!.before.split(' ')[5]);

function movesHtml() {
  const nodes = game!.nodes.slice(1);
  let html = '';
  const sideHtml = () => side && `<div class="side">${side.nodes.map((n, i) => `${n.move!.color === 'w' ? `${moveNo(n)}.` : i ? '' : `${moveNo(n)}…`}${moveButton(n, `data-side="${i + 1}"`, side!.at === i + 1)}`).join('')}</div>`;
  if (side?.base === 0) html += sideHtml();
  for (let i = 0; i < nodes.length; ) {
    const [a, b] = nodes[i].move!.color === 'w' ? [nodes[i], nodes[i + 1]] : [undefined, nodes[i]];
    const cell = (n?: Node) => (n ? moveButton(n, `data-ply="${n.ply}"`, !side && n.ply === ply) : '<span></span>');
    html += `<div class="pair"><span class="no">${moveNo((a ?? b)!)}.</span>${cell(a)}${cell(b)}</div>`;
    if (side && side.base > 0 && (side.base === a?.ply || side.base === b?.ply)) html += sideHtml();
    i += a ? 2 : 1;
  }
  return html;
}

function graphHtml() {
  const nodes = game!.nodes;
  const last = nodes.length - 1;
  const y = (n: Node) => 100 - 100 * ep(n.eval!, turnOf(n), 'w');
  const pts = nodes.map((n, i) => `${i},${y(n).toFixed(2)}`).join(' ');
  const dots = nodes.filter((n) => n.review && MARKED_CLASSES.includes(n.review.cls)).map((n) => `<i style="left:${(100 * n.ply) / last}%;top:${y(n)}%;background:${COLOR[n.review!.cls]}"></i>`).join('');
  return `<div id="graph" title="White's winning chances. Click to jump to a move."><svg viewBox="0 0 ${last} 100" preserveAspectRatio="none" aria-hidden="true"><polygon points="0,100 ${pts} ${last},100" /><line x1="0" x2="${last}" y1="50" y2="50" /></svg>${dots}<b id="cursor"></b></div>`;
}

// ---------- events ----------
document.addEventListener('click', (e) => {
  const graph = (e.target as Element).closest('#graph');
  if (graph) {
    const r = graph.getBoundingClientRect();
    tab = 'moves';
    return goto(Math.round(((e.clientX - r.left) / r.width) * (game!.nodes.length - 1)));
  }
  const b = (e.target as Element).closest<HTMLElement>('button');
  if (!b) return;
  const d = b.dataset;
  if ('saved' in d) {
    const s = savedReviews()[Number(d.saved)];
    settings = { ...settings, ...parseKey(s.quality) };
    void guarded(() => open(summarize(s.pgn)));
  } else if ('open' in d) void guarded(() => open(found[Number(d.open)]));
  else if ('more' in d) void loadMore();
  else if ('new' in d) showImport();
  else if ('tab' in d) { tab = d.tab as typeof tab; renderReview(); }
  else if ('start' in d) { tab = 'moves'; goto(1); }
  else if ('ply' in d) goto(Number(d.ply));
  else if ('side' in d) { side!.at = Number(d.side); step(0); }
  else if ('jump' in d) { const [color, cls] = d.jump!.split(' '); gotoNext((n) => n.move!.color === color && n.review!.cls === cls); }
  else if ('sound' in d) { toggleSound(); renderReview(); }
  else if ('key' in d) gotoNext(isKeyMove);
  else if ('whose' in d) { whose = d.whose as typeof whose; renderReview(); }
  else if ('go' in d) go(d.go!);
  else if ('retry' in d) startRetry();
  else if ('again' in d) { side = undefined; renderReview(); }
  else if ('leave' in d) goto(retry ?? side!.base);
  else if ('best' in d) { const best = current().review!.best!; goto(ply - 1); addMoves([best]); }
  else if ('solution' in d) { const p = retry!; const best = game!.nodes[p].review!.best!; goto(p - 1); addMoves([best]); }
  else if ('line' in d) { const [i, j] = d.line!.split(' ').map(Number); addMoves(current().eval!.lines[i].pv.slice(0, j + 1)); }
});

function go(where: string) {
  if (where === 'start') goto(0);
  else if (where === 'end') goto(Infinity);
  else if (where === 'prev') step(-1);
  else if (where === 'next') step(1);
  else { orientation = orientation === 'white' ? 'black' : 'white'; renderBoard(); }
}

document.addEventListener('keydown', (e) => {
  if ((page === 'review' ? !reviewed() : page !== 'openings') || e.metaKey || e.ctrlKey || e.altKey || (e.target as Element).matches('input, textarea, select')) return;
  const where = { ArrowLeft: 'prev', ArrowRight: 'next', ArrowUp: 'start', ArrowDown: 'end', f: 'flip' }[e.key];
  if (!where) return;
  e.preventDefault();
  if (page === 'openings') openings.key(where); else go(where);
});

document.addEventListener('submit', (e) => {
  if (page !== 'review') return;
  e.preventDefault();
  if ((e.target as Element).id === 'pgn-form') return void loadText($<HTMLTextAreaElement>('#pgn').value);
  if ((e.target as Element).id !== 'user-form') return;
  const user = $<HTMLInputElement>('#user').value.trim();
  if (!user) return;
  // On the website a chess.com link waits for the username of a player, who need not be the user.
  const pending = $<HTMLTextAreaElement>('#pgn').value;
  if (HOSTED && parseLink(pending)) return void loadText(pending, user);
  localStorage.setItem('user', user);
  source = new ChessComGames(user);
  found = [];
  renderFound();
  void loadMore();
});

document.addEventListener('change', async (e) => {
  const t = e.target as HTMLInputElement;
  if (['engine', 'depth', 'workers'].includes(t.id)) {
    settings = { ...settings, [t.id]: t.id === 'engine' ? t.value : Number(t.value) };
    storeSettings(settings);
    const typed = $<HTMLTextAreaElement>('#pgn').value;
    const name = $<HTMLInputElement>('#user').value;
    showImport();
    $<HTMLTextAreaElement>('#pgn').value = typed;
    $<HTMLInputElement>('#user').value = name;
    $(`#${t.id}`).focus();
  }
  if (t.id === 'file' && t.files?.[0]) void loadText(await t.files[0].text());
});

// Pasting a link or a FEN starts the review straight away, on any screen. So does a PGN, except in the
// text box, where the user may still want to edit it.
document.addEventListener('paste', (e) => {
  const text = e.clipboardData?.getData('text') ?? '';
  const field = (e.target as Element).id;
  if (['user', 'games-user', 'note'].includes(field) || !(isLink(text) || isFen(text) || (field !== 'pgn' && /^\s*(\[\w+ "|1\.)/.test(text)))) return;
  e.preventDefault();
  review(text);
});

/** Opens the Review page with a link, PGN or FEN. */
function review(text: string) {
  if (page !== 'review') location.hash = 'review';
  turnTo('review');
  if (!$('#pgn')) showImport();
  $<HTMLTextAreaElement>('#pgn').value = text.trim();
  void loadText(text);
}

// ---------- pages ----------
function turnTo(next: Page) {
  document.querySelectorAll('#site a').forEach((a) => a.toggleAttribute('aria-current', a.getAttribute('href') === `#${next}`));
  if (next === page) return;
  // A finished review stays open in the background; an unfinished one is stopped.
  const finished = reviewed();
  if (page === 'review' && !finished) { session++; closePool(); game = undefined; }
  ({ openings, account, review: undefined })[page]?.hide();
  page = next;
  $('#top').innerHTML = $('#bottom').innerHTML = '';
  if (page === 'review') { if (finished) renderReview(); else showImport(); return; }
  ground.set({ fen: 'start', orientation: 'white', movable: { color: undefined }, highlight: { custom: new Map() }, drawable: { autoShapes: [] }, check: false });
  setEvalBar(0.5, '');
  (page === 'openings' ? openings : account).show();
}
const fromHash = (): Page => (location.hash === '#openings' ? 'openings' : location.hash === '#account' ? 'account' : 'review');
addEventListener('hashchange', () => turnTo(fromHash()));

showImport();
openings.init({ ground, setEvalBar, review });
// http://localhost:5173/?opponents=1800-2200#openings sets the level of the opening statistics.
const level = new URLSearchParams(location.search).get('opponents');
if (level) {
  openings.setBand(level);
  history.replaceState(null, '', location.pathname + location.hash);
}
// http://localhost:5173/?import=<name>#openings adds the repertoires in .local/<name>.pgn.
const file = new URLSearchParams(location.search).get('import');
if (file && !HOSTED) {
  history.replaceState(null, '', location.pathname + location.hash);
  void fetch(`/api/openings/${encodeURIComponent(file)}.pgn`).then(async (r) => {
    if (!r.ok) return alert(`There is no file ${file}.pgn in the .local folder.`);
    const text = await r.text();
    location.hash = 'openings';
    turnTo('openings');
    openings.add(text);
  });
}
void account.init(() => { location.hash = 'account'; });
turnTo(fromHash());
// http://localhost:5173/?game=<link> opens a game directly.
const linked = new URLSearchParams(location.search).get('game');
if (linked) {
  history.replaceState(null, '', location.pathname);
  $<HTMLTextAreaElement>('#pgn').value = linked;
  void loadText(linked);
}
