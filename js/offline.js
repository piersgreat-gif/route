// Saved areas, as the rest of the app sees them.
import { get, unzip } from './offline-store.js';

const KEY = 'route.areas', OLD = 30 * 864e5;
let worker, count = 0; const waiting = new Map();
function ask(op, args, tell) {
  if (!worker) {
    worker = new Worker(new URL('offline-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: d }) => {
      const w = waiting.get(d.n); if (!w) return; if (d.progress) return w.tell?.(d.progress);
      waiting.delete(d.n); if (d.error) w.no(Object.assign(new Error(d.error), { code: d.code })); else w.ok(d.ok);
    };
    worker.onerror = () => { worker = null; for (const w of waiting.values()) w.no(new Error('Saved maps stopped working')); waiting.clear(); };
  }
  return new Promise((ok, no) => { waiting.set(++count, { ok, no, tell }); worker.postMessage({ n: count, op, args }); });
}

let areas = []; try { areas = JSON.parse(localStorage.getItem(KEY)) || []; } catch { /* none saved */ }
const refresh = async () => { areas = await ask('list'); try { if (areas.length) localStorage.setItem(KEY, JSON.stringify(areas)); else localStorage.removeItem(KEY); } catch { /* the list is still in the database */ } return areas; };
export const saved = () => areas;
export const covers = (...points) => areas.some(a => points.every(([lon, lat]) => lat >= a.box[0] && lat <= a.box[2] && lon >= a.box[1] && lon <= a.box[3]));
/** The map service asks apps to say who they are before saving areas, which older installs can't do. */
export const allowed = () => !window.RouteNative || / Route\//.test(navigator.userAgent);
if (areas.length) refresh().catch(() => {}); // the phone may have cleared them to free up space

/* ---------- downloading ---------- */
export let job = null;
export async function save({ id = 'a' + Date.now(), name, center, reach }, tell) { // name can still be on its way
  if (job) throw new Error('Another area is still downloading');
  const mine = job = { id, name: 'New map', step: 'map', bytes: 0, share: 0 };
  try { return await start(mine, name, center, reach, tell); } finally { job = null; await refresh().catch(() => {}); }
}
async function start(mine, name, center, reach, tell) {
  const room = await navigator.storage?.estimate?.().catch(() => null);
  if (room && room.quota - room.usage < 150e6) throw new Error('There isn’t enough free space on this phone');
  navigator.storage?.persist?.().catch(() => {}); // asks the phone not to clear it
  mine.name = await Promise.race([name, new Promise(r => setTimeout(r, 4000))]) || 'Saved area';
  if (mine.stopped) throw Object.assign(new Error('Cancelled'), { code: 'cancelled' });
  tell?.(mine); return ask('download', { id: mine.id, name: mine.name, center, reach }, p => { Object.assign(mine, p); tell?.(mine); });
}
export const cancel = () => { if (job) job.stopped = true; return ask('cancel'); };
export const remove = async id => { await ask('remove', { id }); return refresh(); };
export const clear = async () => { if (areas.length || job) await ask('clear'); areas = []; localStorage.removeItem(KEY); };

/* ---------- using what's saved ---------- */
export const search = (q, at) => ask('search', { q, at });
export const nearby = (cat, at) => ask('nearby', { cat, at });
export const route = (points, mode, opts) => ask('route', { points, mode, opts });

let source; // which copy of the world map is live, as it's replaced every week or so
const live = () => (source ||= fetch('https://tiles.openfreemap.org/planet', { signal: AbortSignal.timeout(12000) }).then(r => r.json()).then(j => j.tiles[0]).catch(async () => { source = null; return (await get('files', 'tiles'))?.url; }));
/** Feeds the map: the saved copy while it's recent, otherwise the live one, falling back to the saved copy without a signal. */
export async function serve({ url }, { signal }) {
  const [, kind, rest] = /^saved:\/\/(tile|font)\/(.+)$/.exec(url);
  if (kind === 'font') {
    const f = decodeURIComponent(rest), had = await get('files', 'font/' + f); if (had) return { data: await unzip(had) };
    try { const r = await fetch('https://tiles.openfreemap.org/fonts/' + f.split('/').map(encodeURIComponent).join('/') + '.pbf', { signal }); if (r.ok) return { data: await r.arrayBuffer() }; } catch (e) { if (signal.aborted) throw e; }
    return { data: new ArrayBuffer(0) }; // a missing alphabet shouldn't hide every other label
  }
  const had = await get('tiles', rest).catch(() => null);
  if (had && (Date.now() - had.at < OLD || !navigator.onLine)) return { data: await unzip(had.d) };
  try {
    const [z, x, y] = rest.split('/'), u = await live(); if (!u) throw new Error('No map');
    const r = await fetch(u.replace('{z}', z).replace('{x}', x).replace('{y}', y), { signal: had ? AbortSignal.any([signal, AbortSignal.timeout(6000)]) : signal });
    if (!r.ok) throw new Error('HTTP ' + r.status); return { data: await r.arrayBuffer() };
  } catch (e) { if (had && !signal.aborted) return { data: await unzip(had.d) }; throw e; }
}
