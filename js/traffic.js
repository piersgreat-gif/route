// Route's own traffic prediction, from speeds that were really measured (see training/ for the sources and tests).
//  - Big roads: what each stretch usually does in your direction, for every hour of a weekday, Friday, Saturday and Sunday.
//  - Local A roads in Britain: how much time each council's roads really lose to traffic, by time of day.
// Anywhere else it says nothing and times stay as the router gave them. It has no live feed, so it can't see
// today's crashes or closures, and the app always labels its output as predicted.
import { routeEdges, bearing, store } from './services.js';

let data;
const file = name => fetch(new URL(name, import.meta.url)).then(r => { if (!r.ok) throw new Error(name); return r.json(); });
const load = () => (data ||= Promise.all([file('traffic-roads.json'), file('traffic-areas.json')]).catch(e => { data = null; throw e; }));

/* ---------- learning from your own drives, on this device ---------- */
const drives = () => store.get('drives', []);
export const driveCount = () => drives().length;
/** Average of how your drives compared with the prediction, held back until there are enough of them. */
export function personalFactor() {
  const d = drives();
  return d.length ? Math.exp(d.reduce((s, x) => s + Math.log(x), 0) / (d.length + 5)) : 1;
}
export function learnDrive(actual, predicted) {
  if (actual < 240 || predicted < 240) return false; // too short to say anything about traffic
  const raw = actual / predicted;
  if (raw < 0.5 || raw > 2) return false; // a stop on the way, or a fault, rather than traffic
  store.set('drives', [...drives(), raw].slice(-40));
  return true;
}

/* ---------- matching a route to what has been measured ---------- */
const PIECE = 400, REACH = 1500, OFF_LINE = 45; // metres
// A motorway sensor speaks fully only for the spot it's on. Further along, meeting the router halfway proved best
// on sensors kept hidden (training/reach.py). The router is far less sure of other roads, so there the sensor wins.
const trust = (cls, away) => (cls === 'motorway' && away > PIECE / 2 ? 0.5 : 1);
const KIND = { M: ['motorway', 'trunk'], A: ['trunk', 'primary', 'secondary'] };
const inside = ([x, y], ring) => { let hit = false; for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) if ((ring[i + 1] > y) !== (ring[j + 1] > y) && x < (ring[j] - ring[i]) * (y - ring[i + 1]) / (ring[j + 1] - ring[i + 1]) + ring[i]) hit = !hit; return hit; };

/** Finds each measured spot the route really passes, going the same way on the same kind of road. */
export function passed(route, edges, zones) {
  const { coords, cum } = route, lat0 = coords[0][1], kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 110540, cell = 0.01, grid = new Map(), out = [];
  const key = (x, y) => Math.floor(x / cell) + ',' + Math.floor(y / cell);
  for (let i = 0; i < coords.length - 1; i++) { // long segments touch several squares
    const [ax, ay] = coords[i], [bx, by] = coords[i + 1], n = Math.max(1, Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay)) / cell * 2));
    for (let s = 0; s <= n; s++) { const k = key(ax + (bx - ax) * s / n, ay + (by - ay) * s / n), g = grid.get(k); if (!g) grid.set(k, [i]); else if (g[g.length - 1] !== i) g.push(i); }
  }
  for (const z of zones) for (const [lat, lon, head, cls, speeds] of z.roads) {
    let best = null; const near = new Set();
    for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) for (const i of grid.get(key(lon + dx * cell / 5, lat + dy * cell / 5)) || []) near.add(i);
    for (const i of near) {
      const ax = (coords[i][0] - lon) * kx, ay = (coords[i][1] - lat) * ky, dx = (coords[i + 1][0] - coords[i][0]) * kx, dy = (coords[i + 1][1] - coords[i][1]) * ky;
      const k = Math.min(1, Math.max(0, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1))), off = Math.hypot(ax + k * dx, ay + k * dy);
      if (off > OFF_LINE || (best && off >= best.off) || Math.abs(((bearing(coords[i], coords[i + 1]) - head + 540) % 360) - 180) > 75) continue;
      best = { off, i, along: cum[i] + k * (cum[i + 1] - cum[i]) };
    }
    if (!best) continue;
    const e = edges.find(e => best.i >= e.from && best.i < e.to);
    if (e && KIND[cls].includes(e.cls)) out.push({ along: best.along, cls: e.cls, speeds, tz: z.tz });
  }
  return out.sort((a, b) => a.along - b.along);
}
export async function prepare(route) {
  route.edges ||= await routeEdges(route.coords, route.cum); // speed limits need these even without a prediction
  if (route.pieces) return route;
  const [zones, areas] = await load(), spots = passed(route, route.edges, zones), { cum, coords } = route, pieces = [];
  const scale = route.seconds / Math.max(1, route.edges.reduce((s, e) => s + e.meters / (e.speed / 3.6), 0));
  for (const e of route.edges) {
    const n = Math.max(1, Math.ceil(e.meters / PIECE)), a = cum[e.from], b = cum[e.to];
    let area; // looked up once an edge, since they are short on local roads
    for (let i = 0; i < n; i++) {
      const mid = a + (b - a) * (i + 0.5) / n; let spot = null;
      for (const s of spots) if (s.cls === e.cls && Math.abs(s.along - mid) < REACH && (!spot || Math.abs(s.along - mid) < Math.abs(spot.along - mid))) spot = s;
      if (!spot && area === undefined) area = (e.cls === 'primary' || e.cls === 'trunk') && areaAt(coords[Math.floor((e.from + e.to) / 2)], areas) || null;
      if (!spot && area && e.cls === 'trunk' && !area.city) area = null; // outside London these are national roads, which the council figures leave out
      pieces.push({ trust: spot ? trust(e.cls, Math.abs(spot.along - mid)) : 0, from: e.from, to: e.to, meters: e.meters / n, usual: e.meters / n / (e.speed / 3.6) * scale, spot, area: spot ? null : area });
    }
  }
  route.areas = areas; route.known = pieces.reduce((s, p) => s + (p.spot || p.area ? p.meters : 0), 0) / Math.max(1, pieces.reduce((s, p) => s + p.meters, 0));
  route.pieces = pieces;
  return route;
}
function areaAt(c, areas) { return areas.list.find(a => c[0] >= a.box[0] && c[1] >= a.box[1] && c[0] <= a.box[2] && c[1] <= a.box[3] && a.rings.filter(r => inside(c, r)).length % 2); }

/* ---------- predicting a route ---------- */
const DAY = 86400000, clocks = {};
/** Weekday (0 = Monday) and hour where the road is, whatever the phone's clock is set to. */
export function localTime(tz, t) {
  const f = clocks[tz] ||= new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }), p = {};
  for (const x of f.formatToParts(t)) p[x.type] = x.value;
  return { day: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday), hour: +p.hour + p.minute / 60 };
}
const speedOf = (s, kind, h) => (s.charCodeAt(kind * 24 + h) - 35) * 1.5;
/** Speeds are averages over each hour, so blend towards the next or last hour rather than jumping. */
export function roadSpeed(s, day, hour) {
  const kind = day <= 3 ? 0 : day - 3, x = hour - 0.5, h = Math.floor(x), k = x - h;
  return 1 / ((1 - k) / speedOf(s, kind, (h + 24) % 24) + k / speedOf(s, kind, (h + 1) % 24));
}
/** Share of the council's all-day delay at this time. Weekends only have the all-day and night figures. */
function delayShare(m, day, hour) {
  if (hour < 7 || hour >= 19) return m.night;
  return day > 4 ? 1 : hour < 10 ? m.morning : hour < 16 ? m.midday : m.evening;
}
const areaTime = (m, a, day, hour) => m.base + m.slope * a.delay * delayShare(m, day, hour);

/** Drives the route in imagination: each stretch is priced at the time you'd reach it. */
export function predict(r, depart) {
  let t = depart.getTime(), total = 0, at = null, atKey = ''; const slow = [], own = personalFactor(), m = r.areas;
  for (const p of r.pieces) {
    let secs = p.usual, level = 0;
    if (p.spot || p.area) {
      const tz = p.spot?.tz || 'Europe/London', k = tz + Math.floor(t / 60000); // working out the date is slow, so once a minute
      if (k !== atKey) { at = localTime(tz, t); atKey = k; }
      if (p.spot) {
        const v = roadSpeed(p.spot.speeds, at.day, at.hour), free = p.spot.free ||= Math.max(...Array.from({ length: 24 }, (_, h) => speedOf(p.spot.speeds, 0, h)));
        secs = (p.meters / (v / 3.6)) ** p.trust * p.usual ** (1 - p.trust); level = v / free < 0.55 ? 2 : v / free < 0.75 ? 1 : 0;
      } else secs = p.usual * areaTime(m, p.area, at.day, at.hour);
    }
    secs *= own;
    const last = slow[slow.length - 1];
    if (level) { if (last && last.level === level && last.to >= p.from) { last.to = Math.max(last.to, p.to); last.meters += p.meters; } else slow.push({ level, from: p.from, to: p.to, meters: p.meters }); }
    total += secs; t += secs * 1000;
  }
  return { seconds: total, factor: total / r.seconds, slow, slowMeters: slow.reduce((s, x) => s + x.meters, 0) };
}
/** The next 24 hours, hour by hour. The first entry is leaving now. */
export function dayAhead(r, now = new Date()) {
  const next = new Date(now); next.setMinutes(0, 0, 0);
  return Array.from({ length: 24 }, (_, i) => {
    const at = i ? new Date(next.getTime() + i * DAY / 24) : now;
    return { at, seconds: predict(r, at).seconds };
  });
}
