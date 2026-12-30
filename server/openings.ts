import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

/** Where the local app keeps a copy of the Openings page for the MCP server (mcp/server.ts) to read. */
export const STATE_FILE = process.env.OPENINGS_FILE ?? fileURLToPath(new URL('../.local/openings.json', import.meta.url));
const LIMIT = 5_000_000;

/** Repertoire files in .local, for http://localhost:5173/?import=<name>. */
function send(req: IncomingMessage, res: ServerResponse): boolean {
  const name = /^\/([\w-]+\.pgn)$/.exec(req.url ?? '')?.[1];
  if (req.method !== 'GET' || !name) return false;
  try {
    const text = fs.readFileSync(join(dirname(STATE_FILE), name));
    res.writeHead(200, { 'Content-Type': 'application/x-chess-pgn; charset=utf-8' }).end(text);
  } catch { res.writeHead(404).end(); }
  return true;
}

async function save(req: IncomingMessage, res: ServerResponse) {
  // Only this app's own page may write here, not other websites open in the browser.
  const own = req.headers.origin === `http://${req.headers.host}` && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? '');
  if (req.method !== 'POST' || !own) return void res.writeHead(403).end();
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      if ((size += c.length) > LIMIT) return void res.writeHead(413).end();
      chunks.push(c);
    }
    const data = { ...JSON.parse(Buffer.concat(chunks).toString()), savedAt: Date.now() };
    fs.mkdirSync(dirname(STATE_FILE), { recursive: true });
    // Written aside and then moved, so a reader never sees half a file.
    fs.writeFileSync(`${STATE_FILE}.new`, JSON.stringify(data));
    fs.renameSync(`${STATE_FILE}.new`, STATE_FILE);
    res.writeHead(204).end();
  } catch {
    res.writeHead(400).end();
  }
}

export const openingsState = (): Plugin => ({
  name: 'openings-state',
  configureServer: (s) => void s.middlewares.use('/api/openings', (q, r) => void (send(q, r) || save(q, r))),
  configurePreviewServer: (s) => void s.middlewares.use('/api/openings', (q, r) => void (send(q, r) || save(q, r))),
});
