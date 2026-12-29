// What's coming up, and when to leave for it: getting to work, and events in the phone's own calendar.
// Events stay on the phone. Only the place written in one is looked up, the same way as typing it into search.
import { store, distance } from './services.js';

const MIN = 60000, DAY = 864e5;
export const prefs = () => ({ workAt: '', days: [0, 1, 2, 3, 4], early: 5, calendar: false, ...store.get('plans', {}) });
export const savePrefs = patch => store.set('plans', { ...prefs(), ...patch });

/** Only the Android app can read a calendar: "on", "off" (not allowed yet), "old" (needs a newer app) or "none" (a browser). */
export const calendarState = () => (!window.RouteNative ? 'none' : !RouteNative.calendar ? 'old' : RouteNative.calendar());

/** The next time they're due at work within a day, by the phone's clock. Days count from Monday = 0. */
export function nextWork({ workAt, days }, now = Date.now()) {
  if (!/^\d\d:\d\d$/.test(workAt || '') || !days?.length) return null;
  const [h, m] = workAt.split(':').map(Number);
  for (const i of [0, 1]) {
    const d = new Date(now); d.setDate(d.getDate() + i); d.setHours(h, m, 0, 0);
    if (+d > now && +d - now <= DAY && days.includes((d.getDay() + 6) % 7)) return +d;
  }
  return null;
}

const ONLINE = /https?:\/\/|\b(zoom|microsoft teams|teams meeting|google meet|hangouts|skype|webex|online|virtual)\b/i;
/** Events in the next day that happen at a place. All-day ones have no time to be there by, and online ones nowhere to go. */
export function readEvents(list, now = Date.now()) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).map(e => ({ title: String(e.title || '').trim() || 'Untitled event', text: String(e.place || '').replace(/\s+/g, ' ').trim(), target: +e.begin, allDay: !!e.allDay }))
    .filter(e => e.text.length > 2 && !ONLINE.test(e.text) && !e.allDay && e.target > now && e.target - now <= DAY)
    .sort((a, b) => a.target - b.target)
    .filter(e => { const k = e.target + e.title + e.text; return !seen.has(k) && seen.add(k); }); // the same event can sit in two calendars
}

/** The latest minute to set off and still arrive in time. secondsAt says how long the trip takes for a given departure. */
export function leaveBy(secondsAt, target, early = 0) {
  const want = target - early * MIN; let at = want;
  for (let i = 0; i < 4; i++) at = want - secondsAt(new Date(at)) * 1000;
  at = Math.floor(at / MIN) * MIN;
  for (let i = 0; i < 90 && at + secondsAt(new Date(at)) * 1000 > want; i++) at -= MIN; // traffic can build faster than setting off sooner helps
  return at;
}

/* ---------- finding the place an event names ---------- */
const SHORT = { street: 'st', road: 'rd', avenue: 'ave', lane: 'ln', drive: 'dr', saint: 'st', square: 'sq', place: 'pl', court: 'ct', and: '' };
const words = s => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’.]/g, '').split(/[^\p{L}\p{N}]+/u).map(w => SHORT[w] ?? w).filter(Boolean);
const POSTCODE = /\b([a-z]{1,2}\d[a-z\d]?) ?(\d[a-z]{2})\b/i;
const postcode = s => { const m = POSTCODE.exec(s || ''); return m && (m[1] + m[2]).toLowerCase(); };
/** Whether a search result really is what the event says. A wrong guess would send someone to the wrong place, so doubt means no. */
export function matches(text, p) {
  const code = postcode(text), theirs = postcode(p.address) || postcode(p.name);
  if (code && theirs) return code === theirs;
  const has = new Set(words(text)), name = words(p.name);
  if (!name.length || !name.every(w => has.has(w))) return false;
  const rest = text.split(',').slice(1).flatMap(words).filter(w => !name.includes(w)); // the town, when they gave one
  const area = new Set(words(p.address));
  return !rest.length || rest.some(w => w.length > 2 && !/^(uk|usa|united|kingdom|england|scotland|wales|st|rd|ave|ln|dr)$/.test(w) && area.has(w));
}
/** Looks for the place as written, then without its first part (often a room or a building's name), then by postcode alone. */
export async function findPlace(text, search) {
  const parts = text.split(','), code = POSTCODE.exec(text)?.[0], tries = [...new Set([text, parts.slice(1).join(',').trim(), code || ''])].filter(t => t.length > 2);
  for (const t of tries) { const hit = (await search(t)).find(p => matches(text, p)); if (hit) return hit; }
  return null;
}

/** Tomorrow's plans are timed from home, if it's set. Today's start where they are now, and wait until that's known. */
export function startFor(target, me, home, now = Date.now()) {
  const later = new Date(target).toDateString() !== new Date(now).toDateString();
  return later && home ? { name: 'Home', coord: home.coord, home: true } : me ? { name: 'here', coord: me } : null;
}
export const there = (start, place) => distance(start.coord, place.coord) < 200;
