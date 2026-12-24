import { makeRoom } from '../history';
import { clean, type Repertoire } from './model';

// The repertoire lives in this browser. When the user is logged in, account.ts copies it to their account.
const KEY = 'repertoire';
let data: Repertoire = read();
const listeners: ((byUser: boolean) => void)[] = [];

function read(): Repertoire {
  try { return clean(JSON.parse(localStorage.getItem(KEY) ?? 'null')); } catch { return clean(null); }
}

export const repertoire = () => data;
/** Called after every change; `byUser` is false when it came from the account. */
export const onChange = (f: (byUser: boolean) => void) => void listeners.push(f);

export function setRepertoire(next: Repertoire, byUser = true) {
  data = next;
  const text = JSON.stringify(data);
  // Saved game reviews can fill the browser's storage. Those can be redone, a repertoire can't.
  for (;;) {
    try { localStorage.setItem(KEY, text); break; } catch (e) { if (!makeRoom()) throw e; }
  }
  listeners.forEach((f) => f(byUser));
}

// Another tab changed it.
addEventListener('storage', (e) => {
  if (e.key !== KEY) return;
  data = read();
  listeners.forEach((f) => f(false));
});
