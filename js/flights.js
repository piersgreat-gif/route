// Live aircraft from adsb.lol, a network of volunteers whose receivers pick up what planes broadcast about themselves.
// adsb.lol gives each internet connection 500 lookups a day, so every phone asks for itself through the Android app (Flights.java).
import { distance, bearing } from './services.js';

const ROUTES = 'https://vrs-standing-data.adsb.lol/routes/'; // which airports a callsign usually links: public domain, kept by volunteers
export const NM = 1852, REACH = 250; // the furthest one lookup can see, in nautical miles
const KNOT = 0.514444, COAST = 45; // seconds a plane may be moved along its last known course before it waits for news

/** Older installs have no way to ask adsb.lol. */
export const allowed = () => !globalThis.window?.RouteNative || typeof window.RouteNative.flights === 'function';

export let left = null; // lookups this connection has today, once adsb.lol has said
async function ask(path, signal) {
  const limit = AbortSignal.timeout(20000), res = await fetch('api/flights/' + path, { cache: 'no-store', signal: signal ? AbortSignal.any([signal, limit]) : limit });
  const n = res.headers.get('X-Left'); if (n) left = +n;
  if (!res.ok) throw Object.assign(new Error('HTTP ' + res.status), { status: res.status, wait: +res.headers.get('Retry-After') || 0 });
  return res.json();
}

/* ---------- planes ---------- */
const KINDS = { A7: 'heli', A1: 'light', B1: 'light', B4: 'light' };
/** Turns one record into what the app shows. Anything the plane didn't send stays null. */
export function read(a, got) {
  if (a.lat == null || a.lon == null || a.seen_pos > 60) return null; // no recent position
  if (/^C/.test(a.category || '') || ['GND', 'TWR'].includes(a.t)) return null; // airport vehicles and masts
  const ground = a.alt_baro === 'ground', call = (a.flight || '').trim().replace(/^[@0]+$/, '');
  return {
    hex: a.hex, call: call || null, reg: a.r || null, type: a.t || null, kind: KINDS[a.category] || 'jet', coord: [a.lon, a.lat], ground,
    alt: ground ? null : a.alt_baro ?? a.alt_geom ?? null, speed: a.gs != null ? a.gs * KNOT : null, track: a.track ?? (ground ? a.true_heading : null) ?? null,
    climb: ground ? null : a.baro_rate ?? a.geom_rate ?? null, at: got - (a.seen_pos || 0) * 1000,
    network: a.type === 'mlat', alarm: ['7500', '7600', '7700'].includes(a.squawk) ? a.squawk : null,
  };
}
const list = j => { const got = Date.now(); return (j.ac || []).map(a => read(a, got)).filter(Boolean); };
/** The middle is rounded to about 1 km, so adsb.lol never gets an exact position. */
export const around = ([lon, lat], nm, signal) => ask(`point/${lat.toFixed(2)}/${((lon + 540) % 360 - 180).toFixed(2)}/${Math.max(5, Math.min(REACH, Math.ceil(nm)))}`, signal).then(list);

/** Where a plane should be now, going by its last reported speed and direction. */
export function where(p, now = Date.now()) {
  if (p.ground || p.speed == null || p.track == null) return p.coord;
  const m = p.speed * Math.min(COAST, Math.max(0, (now - p.at) / 1000)), r = p.track * Math.PI / 180;
  return [p.coord[0] + m * Math.sin(r) / (111320 * Math.max(0.05, Math.cos(p.coord[1] * Math.PI / 180))), p.coord[1] + m * Math.cos(r) / 111320];
}

/* ---------- airlines and searching ---------- */
let lines; // { BAW: ['BA', 'British Airways'] }
export const airlines = () => (lines ||= fetch(new URL('airlines.json', import.meta.url)).then(r => { if (!r.ok) throw new Error('No list'); return r.json(); }).catch(e => { lines = null; throw e; }));
export const airlineOf = (all, call) => (/^[A-Z]{3}\d/.test(call || '') ? all?.[call.slice(0, 3)]?.[1] : null) || null;
/** What to ask for: a ticket says BA117, but the plane itself broadcasts BAW117. */
export function wanted(text, all) {
  const t = text.toUpperCase().replace(/[^A-Z0-9-]/g, ''), plain = t.replace(/-/g, ''), calls = [], m = /^(?=.?[A-Z])([A-Z0-9]{2})0*(\d{1,4}[A-Z]?)$/.exec(plain);
  if (plain.length < 3 || plain.length > 9) return null;
  if (m) for (const [icao, [iata]] of Object.entries(all || {})) if (iata === m[1]) calls.push(icao + m[2]);
  if (plain.length <= 8) calls.unshift(plain);
  return { calls: calls.slice(0, 5), reg: /^\D.*-|^N\d/.test(t) || !/\d/.test(plain) || !m && !/^[A-Z]{3}\d/.test(plain) ? t.slice(0, 10) : null };
}
export async function find(text) {
  const w = wanted(text, await airlines().catch(() => null)); if (!w) return [];
  const found = w.calls.length ? list(await ask('callsign/' + w.calls.join(','))) : [];
  return found.length || !w.reg ? found : list(await ask('reg/' + w.reg));
}

/* ---------- one flight ---------- */
const turn = (a, b) => Math.abs((a - b + 540) % 360 - 180);
/** Which part of a listed route a plane is really on, or null when where it is and where it's heading don't fit. */
export function legOf(airports, p) {
  let best = null;
  for (let i = 0; i + 1 < airports.length; i++) {
    const [a, b] = [airports[i], airports[i + 1]], whole = distance(a.coord, b.coord), done = distance(a.coord, p.coord), togo = distance(p.coord, b.coord);
    if (whole < 1000 || done + togo > whole * 1.2 + 120e3) continue;
    if (p.track != null && !p.ground && done > 90e3 && togo > 90e3 && turn(p.track, bearing(p.coord, b.coord)) > 80) continue; // flying the other way
    if (!best || done + togo - whole < best.extra) best = { from: a, to: b, togo, done, extra: done + togo - whole };
  }
  return best;
}
export async function routeOf(p) {
  if (!/^[A-Z]{3}\d/.test(p.call || '')) return null;
  const res = await fetch(`${ROUTES}${p.call.slice(0, 2)}/${p.call}.json`, { signal: AbortSignal.timeout(15000) });
  if (res.status === 404) return null; if (!res.ok) throw new Error('HTTP ' + res.status);
  const list = ((await res.json())._airports || []).filter(a => a.lat != null && a.lon != null);
  return list.length > 1 ? list.map(a => ({ code: a.iata || a.icao, name: a.name, city: a.location, coord: [a.lon, a.lat] })) : null;
}

/** Keeps a line in one piece where it crosses the edge of the map. */
export const unwrap = cs => { let add = 0; return cs.map(([x, y], i) => { if (i) { const d = x - cs[i - 1][0]; if (d > 180) add -= 360; else if (d < -180) add += 360; } return [x + add, y]; }); };
/** The path flown since take-off, in pieces: a new one starts wherever nobody heard the plane for five minutes. */
export function readTrail(j) {
  const t = j.trace || []; let start = 0;
  t.forEach((x, i) => { if ((x[6] & 2) || (x[3] === 'ground' && i < t.length - 1)) start = i; });
  const flown = t.slice(start), parts = [], end = t.length ? (j.timestamp + t[t.length - 1][0]) * 1000 : 0; let last;
  for (const x of flown) { if (!last || x[0] - last[0] > 300) parts.push([]); parts[parts.length - 1].push([x[2], x[1]]); last = x; }
  return { parts: parts.filter(x => x.length > 1).map(unwrap), model: j.desc || null, built: +j.year || null, seen: flown.length && flown[0][3] === 'ground' ? (j.timestamp + flown[0][0]) * 1000 : null, end };
}
/** The full record is written now and then, so the last stretch comes from a second, shorter one. */
export function join(full, recent) {
  if (!full || !recent) return full || recent;
  const end = full.timestamp + (full.trace[full.trace.length - 1]?.[0] ?? 0), shift = recent.timestamp - full.timestamp;
  return { ...full, trace: [...full.trace, ...recent.trace.filter(x => recent.timestamp + x[0] > end).map(x => [x[0] + shift, ...x.slice(1)])] };
}
export async function trailOf(p) {
  if (!/^[0-9a-f]{6}$/.test(p.hex)) return null;
  const get = kind => ask(`trace/${kind}/${p.hex}`).catch(e => { if (e.status === 404) return null; throw e; }), j = join(...await Promise.all([get('full'), get('recent')]));
  return j && readTrail(j);
}
/** Carries the path on with a position that has just come in. */
export function extend(trail, p) {
  if (p.at <= trail.end + 1000) return;
  const parts = trail.parts, tail = parts[parts.length - 1];
  if (tail && p.at - trail.end <= 300e3) { const x = tail[tail.length - 1][0]; tail.push([p.coord[0] + Math.round((x - p.coord[0]) / 360) * 360, p.coord[1]]); }
  trail.end = p.at;
}
/** The shortest way over the globe between two points. */
export function arc(a, b, n = 64) {
  const r = Math.PI / 180, v = ([x, y]) => [Math.cos(y * r) * Math.cos(x * r), Math.cos(y * r) * Math.sin(x * r), Math.sin(y * r)], p = v(a), q = v(b);
  const w = Math.acos(Math.max(-1, Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2]))); if (w < 1e-6) return [a, b];
  return unwrap(Array.from({ length: n + 1 }, (_, i) => { const s = Math.sin((1 - i / n) * w) / Math.sin(w), e = Math.sin(i / n * w) / Math.sin(w), c = p.map((k, j) => s * k + e * q[j]); return [Math.atan2(c[1], c[0]) / r, Math.atan2(c[2], Math.hypot(c[0], c[1])) / r]; }));
}
