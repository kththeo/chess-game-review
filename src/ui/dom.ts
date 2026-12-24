import type { Key } from '@lichess-org/chessground/types';
import { Chess } from 'chess.js';

export const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const option = (value: string, label: string, chosen: string) => `<option value="${value}" ${value === chosen ? 'selected' : ''}>${label}</option>`;

/** Where each piece may go, in the form the board wants. */
export function legalDests(c: Chess): Map<Key, Key[]> {
  const dests = new Map<Key, Key[]>();
  for (const m of c.moves({ verbose: true })) dests.set(m.from, [...(dests.get(m.from) ?? []), m.to]);
  return dests;
}
