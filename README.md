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
