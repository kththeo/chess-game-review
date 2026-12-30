import type { SupabaseClient, User } from '@supabase/supabase-js';
import { SUPABASE_KEY, SUPABASE_URL } from './config';
import { clean, empty, merge, type Cards, type Repertoire } from './repertoire/model';
import { onChange, repertoire, setRepertoire } from './repertoire/store';
import { $, esc } from './ui/dom';

/** False until the login service is set up in config.ts. */
export const loginReady = !!(SUPABASE_URL && SUPABASE_KEY);

const SESSION = 'account';
/** Whose repertoire is in this browser, so two people sharing a computer don't get each other's moves. */
const OWNER = 'repertoire-owner';

let client: Promise<SupabaseClient> | undefined;
let user: User | undefined;
let note = '';
let showing = false;
let onLogin: () => void = () => {};

const connect = () => (client ??= import('@supabase/supabase-js').then(({ createClient }) =>
  createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { flowType: 'pkce', storageKey: SESSION } })));

// ---------- saving to the account ----------
let running: Promise<boolean> | undefined;
let again = false;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Combines this browser's repertoire with the saved one, both ways. True when everything is saved. */
function sync(): Promise<boolean> {
  if (running) { again = true; return running; }
  running = (async () => {
    let ok: boolean;
    do { again = false; ok = await syncOnce(); } while (again && ok);
    running = undefined;
    return ok;
  })();
  return running;
}

async function syncOnce(): Promise<boolean> {
  const me = user;
  if (!me) return false;
  try {
    const table = (await connect()).from('repertoires');
    const { data, error } = await table.select('data').maybeSingle();
    if (error) throw error;
    if (user?.id !== me.id) return false;
    const saved = clean(data?.data);
    const owner = localStorage.getItem(OWNER);
    const here = owner && owner !== me.id ? empty() : repertoire();
    const joined = merge(here, saved);
    localStorage.setItem(OWNER, me.id);
    if (!same(joined, repertoire())) setRepertoire(joined, false);
    if (!same(joined, saved)) {
      const { error } = await table.upsert({ user_id: me.id, data: joined, updated_at: new Date().toISOString() });
      if (error) throw error;
    }
    note = 'Your openings are saved to your account.';
    return true;
  } catch {
    note = 'Could not reach your account just now. Your openings are safe in this browser and will be saved when it works again.';
    return false;
  } finally { render(); }
}

function same(a: Repertoire, b: Repertoire) {
  const cards = (x: Cards, y: Cards) => Object.keys(x).length === Object.keys(y).length && Object.entries(x).every(([k, v]) => y[k]?.t === v.t && y[k].move === v.move);
  const named = Object.values(a.named);
  return cards(a.w, b.w) && cards(a.b, b.b) && named.length === Object.keys(b.named).length && named.every((n) => { const o = b.named[n.id]; return o?.t === n.t && cards(n.cards, o.cards); });
}

// ---------- logging in and out ----------
async function login() {
  sessionStorage.setItem('came-from-login', '1');
  const { error } = await (await connect()).auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname } });
  if (error) throw error;
}

function forget() {
  user = undefined;
  localStorage.removeItem(OWNER);
  setRepertoire(empty(), false);
}

async function logout() {
  // The openings leave this browser with the user, so make sure the account has them first.
  if (!(await sync())) throw new Error("Your latest changes aren't saved to your account yet, so you're still logged in. Try again when you're online.");
  await (await connect()).auth.signOut({ scope: 'local' });
  forget();
  note = 'You are logged out. Your openings are safe in your account.';
}

async function remove() {
  if (!confirm('Delete your account and all saved openings? This cannot be undone.')) return;
  const c = await connect();
  const { error } = await c.rpc('delete_account');
  if (error) throw new Error('Your account could not be deleted. Try again in a minute.');
  await c.auth.signOut({ scope: 'local' });
  forget();
  note = 'Your account and everything saved in it are deleted.';
}

// ---------- the page ----------
const GOOGLE = '<svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.7 1.2 9.2 3.6l6.9-6.9C35.9 2.4 30.5 0 24 0 14.6 0 6.5 5.4 2.6 13.2l8 6.2C12.4 13.7 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M47 24.6c0-1.6-.2-3.1-.4-4.6H24v9h12.9c-.6 3-2.2 5.5-4.8 7.2l7.7 6C44.4 38 47 32 47 24.6z"/><path fill="#FBBC05" d="M10.5 28.6a14.5 14.5 0 0 1 0-9.2l-8-6.2a24 24 0 0 0 0 21.6l8-6.2z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.2 1.5-5 2.3-8.2 2.3-6.3 0-11.6-4.2-13.5-9.9l-8 6.2C6.5 42.6 14.6 48 24 48z"/></svg>';

function render() {
  const link = $('#site [href="#account"]');
  link.textContent = user ? 'Account' : 'Log in';
  link.hidden = !loginReady && !import.meta.env.DEV;
  if (!showing) return;
  $('#panel').innerHTML = `<header><h1>${user ? 'Your account' : 'Log in'}</h1></header><div class="body account">${
    !loginReady ? '<p>Login isn’t set up yet.</p>'
    : user ? `<p>Logged in as <b>${esc(user.email ?? 'you')}</b></p><p class="dim">${esc(note)}</p>
        <div class="row"><button class="primary" data-account="openings">Go to my openings</button><button data-account="logout">Log out</button></div>
        <small>Logging out also clears your openings from this browser. They stay in your account.</small>
        <button class="danger" data-account="remove">Delete my account</button>`
    : `<p>Log in to keep your openings and practice progress on all your devices.</p>
        <button class="google" data-account="login">${GOOGLE}<span>Continue with Google</span></button>
        <p class="dim">${esc(note)}</p>
        <small>You don’t need an account to review games or build openings. If you log in, we store your email address, name and profile picture from Google, plus your saved openings. Nothing is shared or used for ads, and you can delete it all at any time.</small>`
  }<p class="error" role="alert"></p></div>`;
}

export const account = {
  async init(loggedIn: () => void) {
    onLogin = loggedIn;
    render();
    if (!loginReady) return;
    onChange((byUser) => { if (byUser && user) { note = 'Saving…'; clearTimeout(timer); timer = setTimeout(() => void sync(), 1500); } });
    document.addEventListener('visibilitychange', () => { if (user) void sync(); });
    addEventListener('online', () => { if (user) void sync(); });
    document.addEventListener('click', async (e) => {
      const what = (e.target as Element).closest<HTMLElement>('[data-account]')?.dataset.account;
      if (!what) return;
      if (what === 'openings') { location.hash = 'openings'; return; }
      document.body.classList.add('busy');
      let error = '';
      try { await { login, logout, remove }[what]!(); } catch (x) { error = (x as Error).message || 'That did not work. Try again.'; }
      document.body.classList.remove('busy');
      render();
      if (showing) $('#panel [role=alert]').textContent = error;
    });

    const query = new URLSearchParams(location.search);
    const back = query.has('code') || query.has('error');
    // Visitors who never logged in don't need to download the login code.
    if (!back && !localStorage.getItem(SESSION)) return;
    try {
      const c = await connect();
      const { data } = await c.auth.getSession();
      user = data.session?.user;
      c.auth.onAuthStateChange((event) => { if (event === 'SIGNED_OUT' && user) { user = undefined; note = 'You were logged out. Log in again to keep saving.'; render(); } });
    } catch { /* offline: the browser's own copy still works */ }
    if (back) {
      history.replaceState(null, '', location.pathname + location.hash);
      if (sessionStorage.getItem('came-from-login')) {
        sessionStorage.removeItem('came-from-login');
        if (!user) note = 'The login was cancelled or did not work. Try again.';
        onLogin();
      }
    }
    render();
    if (user) await sync();
  },
  show() { showing = true; render(); },
  hide() { showing = false; },
};
