// MCP server: lets an AI assistant see the opening repertoire and the board in the local app, and ask Stockfish.
// It only reads. The assistant starts it (see .mcp.json); nothing leaves this computer except what the assistant is told.
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { analyse, closeEngine, describe, describeBoard, describeRepertoire, readState } from './coach.ts';

const INSTRUCTIONS = `Helps the user build a chess opening repertoire in their local app.
When they ask about "this position" or for a tip, call get_board first. Check moves with analyse before calling them good or bad, and don't rely on memory for evaluations.
Explain ideas and plans in plain language that fits the rating shown. A popular move that scores well at that rating can suit the user better than the engine's first choice; say so when the difference is small.
You can't save moves: the user plays and saves them in the app.`;

const reply = (text: string) => ({ content: [{ type: 'text' as const, text }] });
const annotations = { readOnlyHint: true, openWorldHint: false };
const moves = z.string().max(2000).optional().describe('Moves from the start, such as "1. e4 c5 2. Nf3". Leave out for the position on the user’s board.');

serveStdio(() => {
  const server = new McpServer({ name: 'chess-openings', version: '1.0.0' }, { instructions: INSTRUCTIONS });
  server.registerTool('get_board', {
    title: 'See the board', annotations, inputSchema: z.object({}),
    description: 'The position on the user’s Openings page right now: moves, opening name, whose turn, the saved move, what players at their level do there, and what the user is doing (building, practising).',
  }, async () => reply(describeBoard(readState())));
  server.registerTool('get_repertoire', {
    title: 'See the repertoire', annotations,
    description: 'All saved lines of one repertoire with opening names, and the most common positions that still have no answer.',
    inputSchema: z.object({
      color: z.enum(['white', 'black']).optional().describe('Leave out for the colour the user has open.'),
      name: z.string().max(60).optional().describe('One of the user’s named repertoires of that colour, or empty for the main one. Leave out for the one they have open.'),
      from: z.string().max(2000).optional().describe('Only lines that start with these moves, such as "1. e4 c5".'),
    }),
  }, async ({ color, name, from }) => reply(describeRepertoire(readState(), color && (color === 'white' ? 'w' : 'b'), from, name)));
  server.registerTool('explore_position', {
    title: 'Look up a position', annotations, inputSchema: z.object({ moves }),
    description: 'Any opening position: name, how often chess.com players at the user’s level choose each move, how it scores for the user’s colour, and the saved answers. Fast; no engine.',
  }, async ({ moves }) => reply(describe(readState(moves !== undefined), moves)));
  server.registerTool('analyse', {
    title: 'Ask Stockfish', annotations,
    description: 'Stockfish’s four best moves with scores and follow-ups, and optionally how other moves compare. Takes a few seconds.',
    inputSchema: z.object({
      moves,
      compare: z.string().max(100).optional().describe('Other moves in this position to judge, such as "Nc3, d3".'),
      depth: z.number().int().min(8).max(24).optional().describe('Search depth, 18 if left out. Higher is slower.'),
    }),
  }, async ({ moves, compare, depth }) => reply(await analyse(readState(moves !== undefined), moves, compare, depth)));
  return server;
});

// The engine is a separate process: don't leave it behind when the assistant goes away.
process.on('exit', closeEngine);
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => process.exit());
process.stdin.on('close', () => process.exit());
