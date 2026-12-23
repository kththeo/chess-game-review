import type { MoveClass } from '../review/types';

export const COLOR: Record<MoveClass, string> = {
  brilliant: '#26c2a3', great: '#749bbf', book: '#b08d6a', best: '#81b64c', excellent: '#81b64c', good: '#95b776',
  forced: '#96af8b', inaccuracy: '#f7c631', mistake: '#ffa459', miss: '#ff7769', blunder: '#fa412d',
};

const text = (t: string, size = 15) => `<text x="12" y="${12 + size * 0.36}" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="800" font-size="${size}" letter-spacing="-.5" fill="#fff">${t}</text>`;
const stroke = (d: string) => `<path d="${d}" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`;
const GLYPH: Record<MoveClass, string> = {
  brilliant: text('!!'), great: text('!'), inaccuracy: text('?!', 13), mistake: text('?'), blunder: text('??', 14),
  book: '<path d="M5.5 7c2.300-.8 4.500-.5 6 .8v10c-1.500-1.200-3.700-1.500-6-.8zM18.500 7c-2.300-.8-4.500-.5-6 .8v10c1.500-1.200 3.700-1.500 6-.8z" fill="#fff"/>',
  best: '<path d="M12 4.500l2.200 4.800 5.200.6-3.900 3.500 1.100 5.200L12 16l-4.600 2.600 1.100-5.200-3.900-3.500 5.200-.6z" fill="#fff"/>',
  excellent: '<path d="M6 11h2.600v7H6zM9.800 11l2.700-5.800c1.300 0 2 .9 1.800 2.100L13.900 10h3.300c1 0 1.700.9 1.500 1.900l-1 4.600c-.2.900-.9 1.500-1.800 1.500H9.800z" fill="#fff"/>',
  good: stroke('M7 12.500l3.500 3.500L17 8.500'),
  forced: stroke('M6.500 12h10M12.500 8l4.200 4-4.200 4'),
  miss: stroke('M8 8l8 8M16 8l-8 8'),
};

const inner = (c: MoveClass) => `<circle cx="12" cy="12" r="12" fill="${COLOR[c]}"/>${GLYPH[c]}`;
export const icon = (c: MoveClass) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${inner(c)}</svg>`;
/** Badge for the top-right corner of a square, in chessground's 100×100 square coordinates. */
export const badge = (c: MoveClass, shiftX: number, shiftY: number) => `<g transform="translate(${76 + shiftX} ${-22 + shiftY}) scale(1.9)">${inner(c)}</g>`;
