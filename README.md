# Game Review

Paste a chess.com game link and get a full game review, analysed on your own computer. Stockfish 19 (WebAssembly) grades every move from Brilliant to Blunder.

```
npm install
npm start        # builds the app and opens it in your browser
npm run dev      # for changing the code: reloads the page on every edit
npm test         # type-check and tests, including real engine runs
npm run build    # only builds, into dist/
```

Pasting a link starts the review. `http://localhost:5173/?game=<link>` opens a game directly. Lichess game links, PGNs, `.pgn` files and chess.com username search work too. So do FENs: paste one on any page to see Stockfish's evaluation and best moves and to try your own, or paste several, one on each line, to get a list. Keys: ←/→ step, ↑/↓ start/end, F flips the board. Move pieces on the board to explore your own lines.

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

- **Repertoire** is where you build. *Start building*: the program plays the opponent's most common move that has no answer yet, you try a move without help, and then you see it next to Stockfish's best three and pick the one to save. *Show me ideas* helps when you have none, *Undo* takes back the last save, and *Save good moves without asking* skips the stop when your move is good. After five moves you can keep going on the same line, play it from memory or go on to a different one. It starts with positions met in at least 1 in 25 games and offers rarer ones when those are answered. You can also play both sides yourself.
- The same page is a map: each move the opponent can play, how often it comes up, your answer, how many moves deep you know what follows, and what is due or still to learn. Click one to go there, then build or practise from that position. You can add a note to any saved move; it shows when you forget the move.
- **Practise** has one button for the day. *Start* first reviews what you are about to forget, from all your repertoires, and then teaches new moves from the open one (10 a day; choose 5 to 20 under *New moves a day*). Below it you see how much is known well, being learned and not learned yet, and which moves you keep missing. *Play a whole game* starts at move 1: choose a line, or let it pick the one you need most, and the bot plays into it. A move that isn't your saved one is stopped straight away. After the line you play on against the bot, are told about mistakes (more than 0.10 of your winning chances) and can take them back, and can open the finished game in the review. *Test yourself* plays saved lines in random order and can also play common moves you have no answer to, and random positions. See [How learning works](#how-learning-works).
- **Games** checks a chess.com player's latest games (up to 100) and shows where each one left the repertoire. *Practise the moves you forgot* asks those positions right away. It can also save the moves you usually play: those played at least three times in a position without an answer, if Stockfish finds them sound.
- **Several repertoires**: next to the main one for each colour you can make others with a name, such as one per gambit. *New repertoire* asks for a name and colour; play the opening's first moves on the board first if it should only cover that opening. Each has its own moves, reviews and notes, so two can hold different answers to the same position. *Games* compares each game with the repertoire it fits best.
- **PGN**: export the open repertoire as one game with variations, for Lichess studies and other opening tools, or import such a file. Answers you already have are kept. Games with a `[Repertoire "name"]` tag go to the repertoire with that name, which is made if needed; `[Orientation "Black"]`, `[Start "d4 e5"]` and `[About "…"]` set its colour, first moves and description. With `[Replace "Yes"]` the file takes the place of that repertoire: moves in both keep their progress, the others are removed. Locally, `http://localhost:5173/?import=<name>#openings` imports `.local/<name>.pgn`.

### How learning works

| What it does | Why |
| --- | --- |
| Saved moves start as *new* and are taught a few at a time, up to five along one line, those met most often first. | Testing everything at once is testing, not learning. Frequent positions pay off first. |
| You try a new move before it is shown, then see your note and the plan of the repertoire. | Guessing first helps you remember the answer, even when the guess is wrong ([Richland et al. 2009](https://pubmed.ncbi.nlm.nih.gov/19751074/)). |
| A new or missed move comes back after something else, until you play it once without help. Then it waits for another day. | One correct recall on each of three days gave 68% after a week, three in one day 26% ([review](https://journals.sagepub.com/doi/full/10.1177/09637214221100484)). |
| Each move has its own schedule, set by [FSRS-6](https://github.com/open-spaced-repetition/awesome-fsrs/wiki/The-Algorithm) to come back when the chance of remembering it falls to 90%, and at least every 180 days. | Hard moves come back sooner and easy ones later than with the same steps for all. |
| Reviews mix the openings of one colour. If a wrong move belongs to a similar position, you are told which, and that position is asked next. | Mixing helps most when things look alike ([Brunmair & Richter 2019](https://pubmed.ncbi.nlm.nih.gov/31556629/)). |
| A move missed on three days asks you to write down why it is the move. | Explaining to yourself helps ([Bisra et al. 2018](https://doi.org/10.1007/s10648-018-9434-x)). |

These studies are about learning in general; nobody seems to have tested them on chess openings. The number of new moves a day and the lesson length are our own choices. Practising a move counts in every repertoire of that colour that plays the same move in the same position. A whole game also teaches the new moves of its line. *Play my lines* and random positions never introduce new moves.

In a whole game the bot plays what chess.com players of about its rating play, as long as the statistics reach, and then Stockfish limited to that rating. Measured with this app's own rating formula over 8 games each, the settings 1500, 1700 and 1900 came out at about 1440, 1600 and 1820, give or take 100 to 200. The setting 1300 came out no weaker than 1500, but varied a lot. A day starts at 4 in the morning.

Space or Enter presses the green button while building or practising. "Moves you know in an average game" adds up how likely each of your saved positions is to come up, according to the statistics.

The logic is in `src/repertoire/model.ts`, `learn.ts` and `pgn.ts`, the page in `view.ts`. The move statistics in `public/book/` come from rated chess.com blitz and rapid games, up to move 12, in five rating bands plus 1800–2200, which overlaps two of them. Choose the level under *Opponents rated*, also while building; `http://localhost:5173/?opponents=1800-2200#openings` sets it too. To rebuild them:

```
node scripts/crawl-openings.mjs games.jsonl 60    # collect games for 60 minutes; stores no player names
node scripts/build-explorer.mjs games.jsonl
node scripts/crawl-openings.mjs more.jsonl 45 1800-2200    # the extra range, built the same way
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

Every push to `main` publishes the app to GitHub Pages (`.github/workflows/pages.yml`). Everything still runs in the visitor's browser. The site has no server, so a chess.com link also needs the username of one of the players; the game is then found through chess.com's official API. The site remembers the last players and searches all their games, so it only asks again for a game none of them played.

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
