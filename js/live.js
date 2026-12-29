// Live arrival sharing: while it's on, sends this phone's position to Route's server (server/live.mjs) so people with the link can follow.
// It only ever starts when asked, and only runs while navigating.
import { server } from './reports.js';

const EVERY = 15000;
let share = null; // { key, link, sent, busy, lost }
export const active = () => share !== null;
export const link = () => share?.link;

async function post(body) {
  const res = await fetch(server() + 'api/live', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw Object.assign(new Error(data?.error || 'Live sharing isn’t available right now.'), { status: res.status });
  return data;
}
/** Starts sharing and gives back the link. Throws if the server can't be reached, so nobody sends a link that doesn't work. */
export async function start(state) {
  const key = (crypto.randomUUID() + crypto.randomUUID()).replaceAll('-', '');
  let id; try { ({ id } = await post({ key, ...state })); } catch (e) { throw e.status ? e : new Error('Live sharing needs a connection. Try again when you have signal.'); }
  share = { key, sent: Date.now(), link: new URL('live#' + id, server() || location.origin + '/').href };
  return share.link;
}
/** Called with every GPS fix; sends only every 15 seconds. Returns false if the server has ended this share. */
export async function update(state) {
  const s = share; if (!s || s.busy || Date.now() - s.sent < EVERY) return true;
  s.busy = true; s.sent = Date.now();
  try { await post({ key: s.key, ...state() }); } catch (e) { if (e.status === 410 && share === s) { share = null; return false; } } // otherwise just no signal: the next one catches up
  finally { s.busy = false; }
  return true;
}
/** Stops sharing. Tries for a few minutes if there's no signal; after half an hour the server forgets by itself. */
export async function stop(done = 'stopped') {
  const s = share; share = null; if (!s) return true;
  for (const wait of [0, 2, 5, 15, 30, 60, 120]) {
    if (wait) await new Promise(r => setTimeout(r, wait * 1000));
    try { await post({ key: s.key, done }); return true; } catch (e) { if (e.status && e.status < 500 && e.status !== 429) return true; }
  }
  return false;
}
