// Road reports shared between drivers through Route's own server (server/reports.mjs).
// Without that server the app still works: reports then stay on this phone, and the app says so.
import { store } from './services.js';

const LOCAL_HOURS = 3;
let shared = [], online = null, asked = '', askedAt = 0;
export const isOnline = () => online === true;

// The Android app runs from files on the phone, so it needs the website's full address. A browser just asks its own site.
export const server = () => { if (!window.RouteNative) return ''; try { return JSON.parse(RouteNative.updateState()).site || ''; } catch { return ''; } };
const device = () => { let d = store.get('device', null); if (!d) store.set('device', d = crypto.randomUUID()); return d; };
async function call(path, body) {
  const res = await fetch(server() + 'api/' + path, { ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, device: device() }) }), signal: AbortSignal.timeout(8000) });
  const data = await res.json().catch(() => null);
  if (!data) { online = false; throw new Error('No reports server'); }
  online = true;
  if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
  return data;
}

const own = () => store.get('marks', []);
const saveOwn = m => store.set('marks', m);
/** Everything to show: shared reports, plus any of yours that never reached the server. */
export function all() {
  const mine = own().filter(m => Date.now() - m.at < LOCAL_HOURS * 3600e3), ids = new Set(mine.map(m => m.id).filter(Boolean));
  return [...shared.map(r => ({ ...r, mine: ids.has(r.id) })), ...mine.filter(m => !m.id).map(m => ({ ...m, id: 'local-' + m.at, local: true, mine: true }))];
}
/** Fetches reports around a point. Only a position rounded to about 10 km is sent. */
export async function load([lon, lat], force) {
  const at = `lat=${lat.toFixed(1)}&lon=${lon.toFixed(1)}`;
  if (!force && at === asked && Date.now() - askedAt < 25000) return false;
  asked = at; askedAt = Date.now();
  try { const r = (await call('reports?' + at)).reports; if (asked === at) shared = r; return true; } catch { online = false; shared = []; return true; }
}
export async function add(kind, coord, heading) {
  const mark = { kind, coord, heading, at: Date.now() };
  try {
    const { report } = await call('reports', { kind, coord, heading });
    shared = [report, ...shared.filter(r => r.id !== report.id)]; saveOwn([...own(), { ...mark, id: report.id }]);
    return { shared: true, id: report.id };
  } catch (e) {
    if (e.status) throw e; // the server understood and said no
    saveOwn([...own(), mark]); return { shared: false, id: 'local-' + mark.at };
  }
}
export async function vote(m, there) {
  if (m.local) return saveOwn(own().filter(x => x.at !== m.at));
  const r = await call(`reports/${m.id}/vote`, { there }).catch(e => { if (e.status === 404) return { removed: true }; throw e; });
  shared = r.removed ? shared.filter(x => x.id !== m.id) : shared.map(x => (x.id === m.id ? r.report : x));
}
