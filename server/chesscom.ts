import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

// chess.com refuses requests that don't say which app they come from, and browsers can't set that
// header, so the local server fetches on the page's behalf. Only the paths below are forwarded.
const USER_AGENT = 'chess-game-review/0.1 (personal local tool)';
const ROUTES: [RegExp, (m: RegExpExecArray) => string][] = [
  // Not part of chess.com's documented API, but the only way to look a game up by its link.
  [/^\/game\/(live|daily)\/(\d{1,20}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i, (m) => `https://www.chess.com/callback/${m[1]}/game/${m[2]}`],
  [/^\/player\/([\w-]{1,40})\/games\/(archives|\d{4}\/\d{2})$/, (m) => `https://api.chess.com/pub/player/${m[1]}/games/${m[2]}`],
];

export function upstream(path: string): string | undefined {
  for (const [pattern, url] of ROUTES) {
    const m = pattern.exec(path);
    if (m) return url(m);
  }
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = upstream((req.url ?? '').split('?')[0]);
  if (!url || req.method !== 'GET') return void res.writeHead(404).end();
  try {
    const r = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
    const json = r.headers.get('content-type')?.includes('json');
    res.writeHead(r.ok && !json ? 502 : r.status, { 'Content-Type': 'application/json' }).end(json ? await r.text() : '{}');
  } catch {
    res.writeHead(504).end();
  }
}

export const chesscom = (): Plugin => ({
  name: 'chesscom',
  configureServer: (s) => void s.middlewares.use('/api/chesscom', (q, r) => void handle(q, r)),
  configurePreviewServer: (s) => void s.middlewares.use('/api/chesscom', (q, r) => void handle(q, r)),
});
