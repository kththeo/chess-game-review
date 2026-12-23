import { Chess } from 'chess.js';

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

const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!?{~}(^)[_]@#$,./&-*++=';
const square = (i: number) => 'abcdefgh'[i % 8] + (Math.floor(i / 8) + 1);

/** Decodes chess.com's two-characters-per-move notation. */
export function decodeMoves(tcn: string) {
  return (tcn.match(/../g) ?? []).map(([a, b]) => {
    const from = ALPHABET.indexOf(a);
    let to = ALPHABET.indexOf(b);
    let promotion: string | undefined;
    if (to > 63) {
      promotion = 'qnrb'[Math.floor((to - 64) / 3)];
      to = from + (from < 16 ? -8 : 8) + ((to - 1) % 3) - 1;
    }
    return { from: square(from), to: square(to), promotion };
  });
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

/** The official API can't look up a link, so look for the game among one player's games, newest first. */
export async function findInArchives(id: string, user: string, ask: (path: string) => Promise<any> = api): Promise<string> {
  const player = `player/${encodeURIComponent(user.toLowerCase())}/games/`;
  const months: string[] | undefined = (await ask(`${player}archives`))?.archives;
  if (!months) throw new Error(`chess.com has no player called “${user}”.`);
  for (const month of months.slice(-24).reverse()) {
    const games: ArchivedGame[] = (await ask(player + month.split('/').slice(-2).join('/')))?.games ?? [];
    const game = games.find((g) => g.url.endsWith(`/${id}`) || g.pgn?.includes(`/${id}"]`));
    if (game?.rules && game.rules !== 'chess') throw new Error(`Only standard chess is supported, not ${game.rules}.`);
    if (game?.pgn) return game.pgn;
  }
  throw new Error(`That game isn't among ${user}'s games from the last two years. Check that the username below played in it. A game that just ended can take a while to appear.`);
}

export async function fetchByLink({ kind, id }: { kind?: 'live' | 'daily'; id: string }): Promise<string> {
  if (HOSTED) {
    const user = localStorage.getItem('user');
    if (!user) throw new Error('Enter the chess.com username of one of the players below, then press “Find games”. You only need to do this once.');
    return findInArchives(id, user);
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
    throw new Error("The app's local server isn't running. Start it again with “npm run dev”.");
  }
  if (r.status === 404) return undefined;
  if (r.status === 504) throw new Error('Could not reach chess.com. Are you online?');
  if (!r.ok) throw new Error(`chess.com refused the request (${r.status}). Try again in a minute, or paste the PGN instead.`);
  return r.json();
}
