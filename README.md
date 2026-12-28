# Game Review

Paste a chess.com game link and get a full game review, analysed on your own computer. Stockfish 19 (WebAssembly) grades every move from Brilliant to Blunder.

```
npm install
npm start        # builds the app and opens it in your browser
npm run dev      # for changing the code: reloads the page on every edit
npm test         # type-check and tests, including real engine runs
npm run build    # only builds, into dist/
```

Pasting a link starts the review. `http://localhost:5173/?game=<link>` opens a game directly. Lichess game links, PGNs, `.pgn` files and chess.com username search work too. Keys: ←/→ step, ↑/↓ start/end, F flips the board. Move pieces on the board to explore your own lines.

**Next key move** jumps between brilliant and great moves, mistakes, misses and blunders. It stops only at your own moves when your chess.com username is saved and matches a player; otherwise pick White, Black or Both above the graph.

## Engine

Choose the engine, depth (12-28) and how many engines run at once on the start screen.

| Engine | Download | Notes |
| --- | --- | --- |
| Stockfish 19 (default) | 99 MB | newest, full network |
| Stockfish 18 | 113 MB | full network; the version chess.com says its Game Review uses |
| Stockfish 19 Lite | 2 MB | small network, default on phones |

A 45-move game on a 10-core Mac took about 10 seconds at depth 16 (the default), 47 at depth 20 and 160 at depth 24 with Stockfish 19. chess.com doesn't publish its depth.

## Openings

The Openings page builds a repertoire: one saved move for each position where it's your turn.

- **Repertoire** is where you build. *Start building*: the program plays the opponent's most common move that has no answer yet, you try a move without help, and then you see it next to Stockfish's best three and pick the one to save. *Show me ideas* helps when you have none, *Undo* takes back the last save, and *Save good moves without asking* skips the stop when your move is good. After five moves you can play the line from memory or go on to a different one. It starts with positions met in at least 1 in 25 games and offers rarer ones when those are answered. You can also play both sides yourself.
- The same page is a map: each move the opponent can play, how often it comes up, your answer, how many moves deep you know what follows, and what is due for review. Click one to go there, then build, review or practise from that position. You can add a note to any saved move; it shows when you forget the move.
- **Practise** has three modes. *Review* plays your lines, but only the parts that are due. *Play the bot* plays every saved line in random order; it can also play common moves you have no answer to (from the statistics, or Stockfish when those run out), so you can try a move and save it. *Random positions* gives one position at a time, those due first. A remembered move is due again after 1, 3, 7, 16, 35 and then 90 days, a missed one straight away.
- **Games** checks a chess.com player's latest games (up to 100) and shows where each one left the repertoire. It can also save the moves you usually play: those played at least three times in a position without an answer, if Stockfish finds them sound.
- **PGN**: export a colour as one game with variations, for Lichess studies and other opening tools, or import such a file. Answers you already have are kept.

Space or Enter presses the green button while building or practising. "Moves you know in an average game" adds up how likely each of your saved positions is to come up, according to the statistics.

The logic is in `src/repertoire/model.ts` and `pgn.ts`, the page in `view.ts`. The move statistics in `public/book/` come from rated chess.com blitz and rapid games, up to move 12, in five rating bands. To rebuild them:

```
node scripts/crawl-openings.mjs games.jsonl 60    # collect games for 60 minutes; stores no player names
node scripts/build-explorer.mjs games.jsonl
```

## Tips from an AI assistant (MCP)

`mcp/server.ts` lets an AI assistant such as Claude see your repertoire and the position on your board, look up the chess.com statistics and ask Stockfish. It only reads, needs no API key and works with the local app only: while the app is open, its Openings page keeps a copy of the repertoire in `.local/openings.json`.

- **Claude Code**: start `claude` in this folder and approve `chess-openings` (set up in `.mcp.json`).
- **Claude Desktop**: Settings → Developer → Edit Config, and add under `mcpServers`: `"chess-openings": { "command": "<path to node>", "args": ["<path to this folder>/mcp/server.ts"] }`. Then restart it.

Needs Node 24 or newer. Then ask, for example, "give me a hint for this position" or "which gaps should I fill first?"

## Login

Login is optional and only stores the repertoire. It uses [Supabase](https://supabase.com) with Google sign-in and stays hidden until `src/config.ts` is filled in.

1. Create a Supabase project and run `supabase/setup.sql` in its SQL editor. The script makes sure each user can only reach their own data.
2. In Google Cloud, create an OAuth client of type *Web application*. Its redirect URI is shown on Supabase's Google provider page. Paste the client ID and secret into that same page, never into this project.
3. In Supabase, under Authentication → URL Configuration, set the website's address as Site URL and add it and `http://localhost:5173/` as redirect URLs.
4. Put the project URL and the publishable key (`sb_publishable_…`) in `src/config.ts`. Both are meant to be public.

Changes are combined per position, the newest one winning, so several devices can be used at once.

## Website version

Every push to `main` publishes the app to GitHub Pages (`.github/workflows/pages.yml`). Everything still runs in the visitor's browser. The site has no server, so a chess.com link also needs the username of one of the players, once; the game is then found through chess.com's official API.

## How chess.com games are fetched

The local server (`server/chesscom.ts`) forwards game lookups to chess.com, so the app needs `npm start` or `npm run dev`; hosting `dist/` alone isn't enough. Username search uses chess.com's documented API. That API can't look up a game by its link, so links use the undocumented address chess.com's own site uses. If chess.com changes it, links stop working but username search and PGNs don't. Games still in progress are refused.

## How moves are graded

Evaluations are turned into winning chances (0–1). A move's grade depends on how much it gives away:

| Grade | Winning chances lost |
| --- | --- |
| Best | 0, the engine's first choice |
| Excellent | up to 0.02 |
| Good | up to 0.05 |
| Inaccuracy | up to 0.10 |
| Mistake | up to 0.20 |
| Blunder | more than 0.20 |

These bands follow chess.com's published ones. chess.com describes the special grades only in words, so the exact rules here are our own (`src/review/classify.ts`):

- **Brilliant**: a sound piece sacrifice in a position that wasn't already completely winning.
- **Great**: the only move that keeps the win or the balance, excluding recaptures and free pieces.
- **Miss**: failing to punish the opponent's mistake or to play a forced mate, without ending up worse.
- **Book**: the position is in the Lichess openings list. **Forced**: there was only one legal move.

Accuracy and the winning-chances curve use Lichess's public formulas, because chess.com's are not public. Compared with 1,532 of chess.com's own scores from beginner to master, accuracy averaged 0.9 points higher, differed by 6.8 points on average in either direction and correlated 0.78 (lite network, depth 14).

## Game rating

`src/review/rating.ts` scores a player's moves with a formula fitted on 1,009 rated chess.com games (both players, rated 100-3200). It uses average loss, loss while the game was still undecided, share of best moves, book moves and time control. On games it hadn't seen it was off by about 400 points (median), and one game pulls every estimate towards the middle. So when the ratings are known, the game rating is the player's own rating plus or minus how the game compares with typical games at that level. chess.com describes its game rating in similar terms, but its formula is not public and the numbers will differ.

## Credits and licence

Stockfish.js and chessground are GPL-3.0, so this project is GPL-3.0-or-later too if you distribute it. Opening names: lichess-org/chess-openings (CC0); refresh with `npm run openings`.
