import { api, fetchByLink, parseLink } from './chesscom';
import { fenPgn, isFen, splitPgn } from './review/game';

export interface GameSummary {
  pgn: string; white: string; black: string; result: string; detail: string;
  /** Set for a position without moves: whose turn it is. */
  toMove?: 'White' | 'Black';
}

const tag = (pgn: string, name: string) => new RegExp(`^\\[${name} "(.*)"\\]`, 'm').exec(pgn)?.[1];

export function summarize(pgn: string, detail?: string): GameSummary {
  const name = (side: 'White' | 'Black') => `${tag(pgn, side)?.replace(/^\?$/, side) ?? side}${/^\d+$/.test(tag(pgn, `${side}Elo`) ?? '') ? ` (${tag(pgn, `${side}Elo`)})` : ''}`;
  const fen = tag(pgn, 'FEN');
  const toMove = fen && /^[\s*]*$/.test(pgn.replace(/^\[.*\]\s*$/gm, '')) ? (fen.split(' ')[1] === 'b' ? 'Black' : 'White') : undefined;
  return { toMove, pgn, white: name('White'), black: name('Black'), result: (tag(pgn, 'Result') ?? '*').replace('1/2-1/2', '½-½'), detail: detail ?? tag(pgn, 'UTCDate') ?? tag(pgn, 'Date') ?? '' };
}

export const isLink = (text: string) => /^(https?:\/\/)?([\w-]+\.)?(chess\.com|lichess\.org)\/\S+$/i.test(text.trim());

/** Accepts a chess.com or Lichess game link, one or more PGNs, or FENs with one on each line. `player` helps the website find a chess.com link. */
export async function fromText(text: string, player?: string): Promise<GameSummary[]> {
  const t = text.trim();
  if (!t) throw new Error('Paste a game link, a PGN or a FEN first.');
  if (isFen(t)) return t.split(/\s*\n\s*/).map((fen) => summarize(fenPgn(fen), fen));
  const chesscom = parseLink(t);
  if (chesscom) return [summarize(await fetchByLink(chesscom, player))];
  const lichess = /^(?:https?:\/\/)?lichess\.org\/(?:game\/)?(\w{8})(?:\w{4})?(?:[/?#].*)?$/.exec(t);
  if (lichess) {
    const r = await get(`https://lichess.org/game/export/${lichess[1]}?clocks=true&evals=false&literate=false`, 'Lichess');
    if (r.status === 404) throw new Error('Lichess has no game at that link.');
    if (!r.ok) throw new Error(`Lichess answered with an error (${r.status}).`);
    return [summarize(await r.text())];
  }
  if (isLink(t)) throw new Error("That link doesn't point to a game. Copy the link from the game's own page.");
  return splitPgn(t).map((p) => summarize(p));
}

async function get(url: string, site: string): Promise<Response> {
  try {
    return await fetch(url);
  } catch {
    throw new Error(`Could not reach ${site}. It may be blocking the request or you may be offline. Pasting the PGN always works.`);
  }
}

/** Loads a chess.com player's games month by month, newest first. */
export class ChessComGames {
  private months?: string[];
  constructor(readonly user: string) {}

  get hasMore() { return !this.months || this.months.length > 0; }

  async more(): Promise<GameSummary[]> {
    this.months ??= (await this.json('archives')).archives.map((u: string) => u.split('/').slice(-2).join('/')) as string[];
    while (this.months.length) {
      const { games } = await this.json(this.months[this.months.length - 1]);
      this.months.pop();
      const list = (games as { pgn?: string; rules: string; time_class: string; end_time: number }[])
        .filter((g) => g.rules === 'chess' && g.pgn)
        .reverse()
        .map((g) => summarize(g.pgn!, `${g.time_class} · ${new Date(g.end_time * 1000).toLocaleDateString()}`));
      if (list.length) return list;
    }
    return [];
  }

  private async json(what: string) {
    const data = await api(`player/${encodeURIComponent(this.user.toLowerCase())}/games/${what}`);
    if (!data) throw new Error(`chess.com has no player called “${this.user}”.`);
    return data;
  }
}
