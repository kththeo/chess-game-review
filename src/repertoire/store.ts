import { makeRoom } from '../history';
import { clean, type Repertoire } from './model';

// The repertoire lives in this browser. When the user is logged in, account.ts copies it to their account.
const KEY = 'repertoire';
/** The repertoires with a name. Apart from the others, so a tab with an older version of the app can't wipe them. */
const NAMED = 'repertoires';
let data: Repertoire = read();
const listeners: ((byUser: boolean) => void)[] = [];

function read(): Repertoire {
  const part = (key: string): unknown => { try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; } };
  return clean({ ...(part(KEY) as object | null), named: part(NAMED) });
}

export const repertoire = () => data;
/** Called after every change; `byUser` is false when it came from the account. */
export const onChange = (f: (byUser: boolean) => void) => void listeners.push(f);

export function setRepertoire(next: Repertoire, byUser = true) {
  data = next;
  const { named, ...main } = data;
  for (const [key, part] of [[KEY, main], [NAMED, named]] as const) {
    const text = JSON.stringify(part);
    // Saved game reviews can fill the browser's storage. Those can be redone, a repertoire can't.
    for (;;) {
      try { localStorage.setItem(key, text); break; } catch (e) { if (!makeRoom()) throw e; }
    }
  }
  listeners.forEach((f) => f(byUser));
}

// Another tab changed it.
addEventListener('storage', (e) => {
  if (e.key !== KEY && e.key !== NAMED) return;
  data = read();
  listeners.forEach((f) => f(false));
});
