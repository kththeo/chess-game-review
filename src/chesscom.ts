import { Chess } from 'chess.js';
import { decodeMoves } from './tcn';

/** What chess.com's site returns for one game (only the parts used here). */
export interface CallbackGame {
  isFinished: boolean;
  type: string;
  typeName?: string;
  moveList: string;
  /** Tenths of a second left after each move; live games only. */
  moveTimestamps?: string;
  pgnHeaders: Record<string, string | number>;
}

/** Recognises /game/live/1, /game/1, /live/game/1, /analysis/game/live/1/review … with numeric or UUID ids. */
export function parseLink(text: string): { kind?: 'live' | 'daily'; id: string } | undefined {
  const url = /^(?:https?:\/\/)?(?:[\w-]+\.)?chess\.com(\/[^\s?#]*)/i.exec(text.trim());
  if (!url || !/\/game\b|\/(live|daily)\b/i.test(url[1])) return undefined;
  const id = /\/(\d{5,20}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?=\/|$)/i.exec(url[1])?.[1];
  const kind = /\/(live|daily)\b/i.exec(url[1])?.[1].toLowerCase() as 'live' | 'daily' | undefined;
  return id ? { kind, id } : undefined;
}

const clock = (tenths: number) => {
  const s = Math.floor(tenths / 10);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n, i) => (i ? String(n).padStart(2, '0') : n)).join(':');
};

export function toPgn(g: CallbackGame): string {
  if (!g.isFinished) throw new Error('That game is still being played. It can be reviewed once it is over.');
  if (g.type !== 'chess') throw new Error(`Only standard chess is supported, not ${g.typeName ?? g.type}.`);
  const { FEN, SetUp: _, ...headers } = g.pgnHeaders;
  const c = new Chess(FEN ? String(FEN) : undefined);
  const times = g.moveTimestamps?.split(',').map(Number) ?? [];
  for (const [i, m] of decodeMoves(g.moveList).entries()) {
    c.move(m);
    if (Number.isFinite(times[i])) c.setComment(`[%clk ${clock(times[i])}]`);
  }
  for (const [k, v] of Object.entries(headers)) c.setHeader(k, String(v));
  return c.pgn();
}

/** True for the public website, which has no local server and can only use chess.com's official API. */
export const HOSTED = import.meta.env.VITE_HOSTED === '1';

interface ArchivedGame { url: string; pgn?: string; rules: string }

/** The game can't be found without the username of someone who played it. */
export class NeedsPlayer extends Error {}

/**
 * The official API can't look up a link, so look for the game among these players' games, newest month first.
 * Also returns the player it was found with.
 */
export async function findInArchives(id: string, users: string[], ask: (path: string) => Promise<any> = api): Promise<{ pgn: string; user: string }> {
  const months = new Map<string, string[]>();
  const games = (user: string) => `player/${encodeURIComponent(user.toLowerCase())}/games/`;
  let known = 0;
  for (const user of users) {
    const archives: string[] | undefined = (await ask(`${games(user)}archives`))?.archives;
    if (!archives) continue;
    known++;
    for (const url of archives.slice(-24)) {
      const month = url.split('/').slice(-2).join('/');
      months.set(month, [...(months.get(month) ?? []), user]);
    }
  }
  if (!known) throw new NeedsPlayer(`chess.com has no player called “${users.join('” or “')}”.`);
  const passed = new Set<string>();
  for (const month of [...months.keys()].sort().reverse()) {
    for (const user of months.get(month)!) {
      if (passed.has(user)) continue;
      const list: ArchivedGame[] = (await ask(games(user) + month))?.games ?? [];
      const game = list.find((g) => g.url.endsWith(`/${id}`) || g.pgn?.includes(`/${id}"]`));
      if (game?.rules && game.rules !== 'chess') throw new Error(`Only standard chess is supported, not ${game.rules}.`);
      if (game?.pgn) return { pgn: game.pgn, user };
      // Live games are numbered in the order they start, so months before an older game can't have it.
      if (/^\d+$/.test(id) && list.some((g) => Number(/\/live\/(\d+)$/.exec(g.url)?.[1] ?? Infinity) < Number(id))) passed.add(user);
    }
  }
  throw new NeedsPlayer(`That game isn't among the games of ${users.join(', ')} from the last two years. Enter the username of someone who played in it below, then press “Find games”. A game that just ended can take a while to appear.`);
}

/** Players whose games have been opened by link on the website, latest first, and the user. */
function players(): string[] {
  let saved: string[] = [];
  try { saved = JSON.parse(localStorage.getItem('players') ?? '[]') as string[]; } catch { /* start again */ }
  const user = localStorage.getItem('user');
  const all = user ? [user, ...saved] : saved;
  return all.filter((p, i) => all.findIndex((q) => q.toLowerCase() === p.toLowerCase()) === i).slice(0, 6);
}

/** `player` is someone who played in the game; without it the website tries the players it knows. */
export async function fetchByLink({ kind, id }: { kind?: 'live' | 'daily'; id: string }, player?: string): Promise<string> {
  if (HOSTED) {
    const users = player ? [player] : players();
    if (!users.length) throw new NeedsPlayer('Enter the chess.com username of one of the players below, then press “Find games”. The website remembers it for their other games.');
    const { pgn, user } = await findInArchives(id, users);
    if (!localStorage.getItem('user')) localStorage.setItem('user', user);
    localStorage.setItem('players', JSON.stringify([user, ...players().filter((p) => p.toLowerCase() !== user.toLowerCase())]));
    return pgn;
  }
  for (const k of kind ? [kind] : (['live', 'daily'] as const)) {
    const r = await api(`game/${k}/${id}`);
    if (r) return toPgn(r.game);
  }
  throw new Error('chess.com has no game at that link.');
}

/** Asks the local server, which forwards to chess.com. Undefined means "not found". */
export async function api(path: string) {
  let r: Response;
  try {
    r = await fetch(HOSTED ? `https://api.chess.com/pub/${path}` : `/api/chesscom/${path}`);
  } catch {
    if (HOSTED) throw new Error('Could not reach chess.com. Try again in a minute, or paste the PGN instead (Share → PGN on the game page).');
    throw new Error("The app's local server isn't running. Start it again with “npm start”.");
  }
  if (r.status === 404) return undefined;
  if (r.status === 504) throw new Error('Could not reach chess.com. Are you online?');
  if (!r.ok) throw new Error(`chess.com refused the request (${r.status}). Try again in a minute, or paste the PGN instead.`);
  return r.json();
}
