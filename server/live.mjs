// Live arrival sharing. Someone driving sends where they are every so often, and anyone with their link can see it.
// Everything here is held in memory only and never written to a database, so there is no record of where anyone went.
// The phone keeps a secret key. The link carries a code worked out from that key, so a link can look but can't change anything,
// and if the server restarts the phone's next update puts everything back.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { connection } from './reports.mjs';

const MIN = 60e3;
export const FORGET = 30 * MIN; // with no word from the phone, the position is deleted
const LONGEST = 24 * 60 * MIN, SOONEST = 4e3, MAX_SHARES = 5000, NEW_PER_NET = 30, ENDS = ['arrived', 'stopped'];
const fail = (status, error) => Object.assign(new Error(error), { status });
const num = (x, lo, hi) => typeof x === 'number' && x >= lo && x <= hi;
const place = c => Array.isArray(c) && c.length === 2 && num(c[0], -180, 180) && num(c[1], -90, 90);
const words = (s, n = 80) => (typeof s === 'string' ? s.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, n) : '');

export function createLive({ now = Date.now } = {}) {
  const shares = new Map(), fresh = new Map(), salt = randomBytes(32);
  let freshAt = now();
  /** Forgets anything old. Runs on every request, and now and then while anything is shared. */
  function tidy() {
    const t = now();
    for (const [id, s] of shares) if (t - s.at > FORGET || t - s.began > LONGEST) shares.delete(id);
    if (t - freshAt > 10 * MIN) { fresh.clear(); freshAt = t; }
  }
  function update(b, ip) {
    if (!/^[\w-]{40,80}$/.test(b.key || '')) throw fail(400, 'Bad request');
    const id = createHash('sha256').update('route-live ' + b.key).digest('base64url').slice(0, 22), old = shares.get(id), t = now();
    if (old?.state === 'arrived' || old?.state === 'stopped') { if (b.done) return { id }; throw fail(410, 'Sharing has ended'); } // a late update can't bring it back
    if (b.done !== undefined) {
      if (!ENDS.includes(b.done)) throw fail(400, 'Bad request');
      if (old) shares.set(id, { state: b.done, at: t, began: old.began, dest: b.done === 'arrived' ? { name: old.dest.name } : null }); // the position goes straight away
      return { id };
    }
    if (!place(b.coord) || !place(b.dest?.coord) || !num(b.arrive, t - 10 * MIN, t + 7 * LONGEST) || !num(b.meters, 0, 5e7)) throw fail(400, 'Bad position');
    if (old && t - old.at < SOONEST) throw fail(429, 'Too soon');
    if (!old) {
      const net = createHmac('sha256', salt).update(connection(ip)).digest('hex'), n = fresh.get(net) || 0;
      if (n >= NEW_PER_NET || shares.size >= MAX_SHARES) throw fail(429, 'Live sharing is busy. Try again in a few minutes.');
      fresh.set(net, n + 1);
    }
    shares.set(id, {
      state: 'going', at: t, began: old?.began ?? t, coord: b.coord, heading: num(b.heading, 0, 360) ? b.heading : null, arrive: Math.round(b.arrive), meters: Math.round(b.meters),
      dest: { name: words(b.dest.name) || 'their destination', coord: b.dest.coord }, via: words(b.via) || null, resting: b.resting === true, mode: ['drive', 'walk', 'bike'].includes(b.mode) ? b.mode : 'drive',
    });
    return { id };
  }
  function look(id) {
    const s = shares.get(id); if (!s) throw fail(404, 'Nothing shared here');
    const { at, began, ...rest } = s; return { ...rest, age: now() - at }; // an age, since the viewer's clock may be wrong
  }
  /** Answers one /api/live request. */
  function answer({ method, url, type, text = '', ip = '' }) {
    try {
      tidy();
      const m = /^\/api\/live(?:\/([\w-]{22}))?$/.exec(new URL(url, 'http://x').pathname);
      if (!m) throw fail(404, 'Not found');
      if (method === 'GET' && m[1]) return { status: 200, out: look(m[1]) };
      if (method !== 'POST' || m[1]) throw fail(405, 'Not allowed');
      if (!/^application\/json/.test(type || '')) throw fail(415, 'Send JSON');
      if (text.length > 2000) throw fail(413, 'Too big');
      let b; try { b = JSON.parse(text); } catch { throw fail(400, 'Bad JSON'); }
      if (!b || typeof b !== 'object') throw fail(400, 'Bad request');
      return { status: 200, out: update(b, ip) };
    } catch (e) { if (!e.status) console.error('live sharing failed:', e.name); return { status: e.status || 500, out: { error: e.status ? e.message : 'Something went wrong' } }; } // never logs a position
  }
  return { answer, tidy, size: () => shares.size };
}
