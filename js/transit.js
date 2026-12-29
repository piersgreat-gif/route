// Buses, trains, trams and ferries from Transitous, a volunteer-run service using the operators' own timetables.
// A time only counts as live when the operator is tracking that service. Everything else is a timetable, and says so.
import { distance } from './services.js';

const API = 'https://api.transitous.org/api';
export const ON = true; // set to false to leave bus and train times out
/** Transitous asks every app to say who it is and how to reach its makers. Only newer copies of the Android app do. */
export const allowed = () => !window.RouteNative || / Route\/\S+ \(\+/.test(navigator.userAgent);

const KINDS = [
  [/^(BUS|COACH|ODM|FLEX)$/, 'bus', 'Bus'], [/^(TRAM|CABLE_CAR|FUNICULAR|AERIAL_LIFT|AREAL_LIFT)$/, 'tram-front', 'Tram'], [/^FERRY$/, 'ship', 'Ferry'],
  [/^AIRPLANE$/, 'plane', 'Flight'], [/^(SUBWAY|METRO)$/, 'train-front', 'Underground'], [/RAIL|SUBURBAN|LONG_DISTANCE/, 'train-front', 'Train'],
];
export function kindOf(mode) { const k = KINDS.find(([re]) => re.test(mode)); return k ? { icon: k[1], label: k[2] } : { icon: 'bus', label: 'Service' }; }

/** Colours come from outside, so only a real colour gets through, with whichever text shows up best on it. */
export function colours(hex) {
  const ok = /^[0-9a-f]{6}$/i.test(hex || ''), bg = ok ? '#' + hex : '#2f6fc0';
  const [r, g, b] = [1, 3, 5].map(i => { const c = parseInt(bg.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return { bg, ink: 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000000' : '#ffffff' };
}
/** What people call it. Trains often only carry an internal code, so those go by who runs them. */
export function lineName(x) {
  const short = String(x.routeShortName || '').trim(), shown = String(x.displayName || '').trim();
  return short || (shown && shown !== x.tripShortName && !/^[A-Z]{2}\d{4,}$/.test(shown) ? shown : '') || x.agencyName || kindOf(x.mode).label;
}
function decode(str, precision) {
  const out = [], f = 10 ** precision; let i = 0, lat = 0, lon = 0;
  const next = () => { let b, s = 0, r = 0; do { b = str.charCodeAt(i++) - 63; r |= (b & 31) << s; s += 5; } while (b >= 32); return r & 1 ? ~(r >> 1) : r >> 1; };
  while (i < str.length) { lat += next(); lon += next(); out.push([lon / f, lat / f]); }
  return out;
}
const time = s => (s ? Date.parse(s) : null);
/** Minutes late, only when it's really being tracked. */
const late = (live, real, planned) => (live && real && planned ? Math.round((time(real) - time(planned)) / 60000) : null);

function readLeg(l) {
  const stop = p => ({ name: p.name, coord: [p.lon, p.lat], tz: p.tz, track: p.track || p.scheduledTrack || '' }), ride = l.mode !== 'WALK';
  const base = { ride, mode: l.mode, start: time(l.startTime), end: time(l.endTime), from: stop(l.from), to: stop(l.to), meters: l.distance || 0, coords: l.legGeometry?.points ? decode(l.legGeometry.points, l.legGeometry.precision ?? 6) : [[l.from.lon, l.from.lat], [l.to.lon, l.to.lat]] };
  if (!ride) return base;
  return {
    ...base, ...kindOf(l.mode), line: lineName(l), agency: l.agencyName || '', headsign: l.headsign || '', ...colours(l.routeColor), live: !!l.realTime, cancelled: !!l.cancelled,
    lateStart: late(l.realTime, l.startTime, l.scheduledStartTime), lateEnd: late(l.realTime, l.endTime, l.scheduledEndTime),
    stops: (l.intermediateStops || []).map(s => ({ name: s.name, coord: [s.lon, s.lat], tz: s.tz, at: time(s.arrival || s.departure), cancelled: !!s.cancelled })),
    alerts: [...new Set((l.alerts || []).map(a => a.headerText).filter(Boolean))],
  };
}
/** Turns an answer into journeys, leaving out any that rely on something cancelled. */
export function readPlan(data) {
  const trips = (data.itineraries || []).map(i => ({ start: time(i.startTime), end: time(i.endTime), seconds: i.duration, legs: i.legs.map(readLeg).filter(l => l.ride || l.end - l.start >= 30000 || l.meters > 30) }))
    .filter(t => t.legs.some(l => l.ride) && !t.legs.some(l => l.cancelled));
  for (const t of trips) { t.rides = t.legs.filter(l => l.ride); t.walk = t.legs.reduce((s, l) => s + (l.ride ? 0 : (l.end - l.start) / 1000), 0); }
  return { trips, more: data.nextPageCursor || null, walk: data.direct?.find(d => d.legs?.every(l => l.mode === 'WALK'))?.duration ?? null };
}

async function ask(path, params, signal) {
  const limit = AbortSignal.timeout(20000), r = await fetch(`${API}/${path}?${new URLSearchParams(params)}`, { signal: signal ? AbortSignal.any([signal, limit]) : limit });
  if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { status: r.status });
  return r.json();
}
const at = ([lon, lat]) => `${lat.toFixed(5)},${lon.toFixed(5)}`;
/** Journeys between two points. `when` is a time to leave, or to arrive by. */
export async function plan(from, to, { when, arriveBy, cursor } = {}, signal) {
  const q = { fromPlace: at(from), toPlace: at(to), time: new Date(when || Date.now()).toISOString(), arriveBy: !!arriveBy, numItineraries: 4, ...(cursor && { pageCursor: cursor }) };
  const first = readPlan(await ask('v5/plan', q, signal));
  if (first.trips.length || cursor) return first;
  // Nothing within a 15 minute walk, which is common in the countryside, so allow a longer one.
  const far = readPlan(await ask('v5/plan', { ...q, maxPreTransitTime: 2700, maxPostTransitTime: 2700 }, signal)); far.walk ??= first.walk; return far;
}

/** What leaves next from a list of stop times, for the stop that was picked rather than its neighbours. */
export function readBoard(data, coord, kind, now = Date.now()) {
  let list = (data.stopTimes || []).filter(s => s.place.pickupType !== 'NOT_ALLOWED' && (s.place.departure || s.place.scheduledDeparture)).map(s => ({
    mode: s.mode, ...kindOf(s.mode), line: lineName(s), headsign: s.headsign || s.tripTo?.name || '', agency: s.agencyName || '', ...colours(s.routeColor), live: !!s.realTime, cancelled: !!(s.cancelled || s.tripCancelled || s.place.cancelled),
    at: time(s.place.departure || s.place.scheduledDeparture), late: late(s.realTime, s.place.departure, s.place.scheduledDeparture), track: s.place.track || s.place.scheduledTrack || '', tz: s.place.tz, away: distance(coord, [s.place.lon, s.place.lat]),
  })).filter(s => s.at > now - 30000);
  const want = { bus: s => s.icon === 'bus', tram: s => s.icon === 'tram-front', rail: s => s.icon === 'train-front', ferry: s => s.icon === 'ship' }[kind];
  if (want && list.some(want)) list = list.filter(want);
  if (kind === 'bus' || kind === 'tram') { const near = Math.min(...list.map(s => s.away)); list = list.filter(s => s.away <= near + 12); } // the stop across the road goes the other way
  const seen = new Set();
  return list.sort((a, b) => a.at - b.at).filter(s => { const k = [s.line, s.headsign, s.at, s.track].join('|'); return !seen.has(k) && seen.add(k); }).slice(0, 10);
}
const ONLY = { bus: 'BUS,COACH', tram: 'TRAM,FUNICULAR', rail: 'RAIL,SUBWAY', ferry: 'FERRY' }; // otherwise buses outside a big station crowd out its trains
export async function board(coord, kind, signal) {
  for (const radius of kind === 'bus' || kind === 'tram' ? [50, 150] : [200, 400]) {
    const list = readBoard(await ask('v5/stoptimes', { center: at(coord), radius, n: 40, mode: ONLY[kind] }, signal), coord, kind); if (list.length) return list;
  }
  return [];
}
export const clock = (ms, tz) => { const o = { hour: 'numeric', minute: '2-digit' }; try { return new Date(ms).toLocaleTimeString([], { ...o, timeZone: tz || undefined }); } catch { return new Date(ms).toLocaleTimeString([], o); } };
