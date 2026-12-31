import { Chess } from 'chess.js';
import { describe, expect, test } from 'vitest';
import { upstream } from '../server/chesscom';
import { findInArchives, parseLink, toPgn, type CallbackGame } from '../src/chesscom';
import { parseGame } from '../src/review/game';

const UUID = '38118c71-fef6-11f1-ab81-c3d7e201000f';
test.each([
  ['https://www.chess.com/game/live/190574339352', 'live', '190574339352'],
  ['https://www.chess.com/game/live/190574339352?move=12&username=someone', 'live', '190574339352'],
  ['chess.com/game/daily/123456789', 'daily', '123456789'],
  ['https://www.chess.com/game/190574339352', undefined, '190574339352'],
  ['https://www.chess.com/live/game/190574339352', 'live', '190574339352'],
  ['https://www.chess.com/analysis/game/live/190574339352/review', 'live', '190574339352'],
  [`https://www.chess.com/game/live/${UUID}`, 'live', UUID],
])('link %s', (url, kind, id) => expect(parseLink(url)).toEqual({ kind, id }));

test.each(['https://www.chess.com/home', 'https://www.chess.com/member/someone', '1. e4 e5', `[Link "https://www.chess.com/game/live/190574339352"]`])('not a game link: %s', (t) => expect(parseLink(t)).toBeUndefined());

describe('toPgn', () => {
  const game: CallbackGame = {
    isFinished: true, type: 'chess', moveTimestamps: '2989,2982,36000',
    moveList: 'lBYIBJ0KmCZRgvWOiy6EfmEvmv2Ueg3Nbl5ZyG9VlA70abVcdc46cl!TjzIzlz6IAu8!zXIGba95XWGafa07WOZIOA56Az65zANFpxT3vm3Mmt7TufTDae!2AsMCtCICsuDufu1LnvCsuA57ea2TAuLDuETMaG76GOKCORCuRQsmgfmwfg64',
    pgnHeaders: { White: 'a', Black: 'b', WhiteElo: 2386, Result: '0-1', SetUp: '1', FEN: new Chess().fen() },
  };
  test('decodes a real game', () => {
    const g = parseGame(toPgn(game));
    expect(g.nodes.at(-1)!.fen).toBe('r7/8/2R3p1/3P2k1/5pNp/4pPnP/2P3P1/6K1 w - - 6 46');
    expect(g.nodes[1].clock).toBe('0:04:58');
    expect(g.nodes[3].clock).toBe('1:00:00');
    expect(g.headers.WhiteElo).toBe('2386');
  });
  test('refuses games in progress and variants', () => {
    expect(() => toPgn({ ...game, isFinished: false })).toThrow(/still being played/);
    expect(() => toPgn({ ...game, type: 'chess960' })).toThrow(/Only standard/);
  });
});

test('the local server only forwards game lookups', () => {
  expect(upstream('/game/live/190574339352')).toBe('https://www.chess.com/callback/live/game/190574339352');
  expect(upstream('/player/hikaru/games/2026/12')).toBe('https://api.chess.com/pub/player/hikaru/games/2026/12');
  for (const p of ['/game/live/../../x', '/player/a/games/../../b', '/https://example.com', '/']) expect(upstream(p)).toBeUndefined();
});

test('finds a linked game among a player\'s archived games', async () => {
  const asked: string[] = [];
  const ask = async (p: string) => {
    asked.push(p);
    if (p.endsWith('archives')) return p.includes('ghost') ? undefined : { archives: ['https://x/2026/11', 'https://x/2026/12'] };
    return { games: p.endsWith('12') ? [{ url: 'https://www.chess.com/game/live/200', pgn: 'new', rules: 'chess' }] : [{ url: 'https://www.chess.com/game/live/100', pgn: `[Link "https://www.chess.com/game/live/${UUID}"]`, rules: 'chess' }] };
  };
  expect(await findInArchives('200', ['Someone'], ask)).toEqual({ pgn: 'new', user: 'Someone' });
  expect(asked).toEqual(['player/someone/games/archives', 'player/someone/games/2026/12']);
  expect((await findInArchives(UUID, ['someone'], ask)).pgn).toContain(UUID);
  await expect(findInArchives('50', ['someone'], ask)).rejects.toThrow(/isn't among/);
  await expect(findInArchives('1', ['ghost'], ask)).rejects.toThrow(/no player/);
});

test('looks through the games of every known player, no further back than needed', async () => {
  const asked: string[] = [];
  const live = (n: number) => ({ url: `https://www.chess.com/game/live/${n}`, pgn: `game ${n}`, rules: 'chess' });
  const games: Record<string, Record<string, unknown[]>> = {
    ann: { '2026/10': [live(10)], '2026/11': [live(20)], '2026/12': [live(40)] },
    bob: { '2026/11': [live(25)], '2026/12': [live(45), { url: 'https://www.chess.com/game/daily/7', pgn: 'daily 7', rules: 'chess' }] },
  };
  const ask = async (p: string) => {
    asked.push(p);
    const [, user, month] = /^player\/(\w+)\/games\/(.*)$/.exec(p)!;
    if (month === 'archives') return games[user] && { archives: Object.keys(games[user]).map((m) => `https://x/${m}`) };
    return { games: games[user][month] };
  };
  expect(await findInArchives('25', ['ann', 'gone', 'bob'], ask)).toEqual({ pgn: 'game 25', user: 'bob' });
  expect(await findInArchives('10', ['bob', 'ann'], ask)).toEqual({ pgn: 'game 10', user: 'ann' });
  expect(await findInArchives('7', ['ann', 'bob'], ask)).toEqual({ pgn: 'daily 7', user: 'bob' });
  asked.length = 0;
  await expect(findInArchives('30', ['ann', 'bob'], ask)).rejects.toThrow(/games of ann, bob/);
  expect(asked.filter((p) => p.endsWith('2026/10'))).toEqual([]);
});
