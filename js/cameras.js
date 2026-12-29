// Speed cameras along a drive, from OpenStreetMap, and noticing when someone is over the limit.
// Volunteers map the cameras, so some are missing or gone. Nothing is added to what the map says.
import { bearing, distance, openMap } from './services.js';
import { project } from './nav.js';

// Warning drivers about cameras is banned or restricted here (checked 2026-12-29).
export const BANNED = ['CH', 'CY', 'DE', 'FR', 'KW', 'LI', 'MK'];
const apart = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const REACH = 60000, EARLY = 20000, LOST = 45000; // metres of road per lookup, how soon to fetch the next, and the wait after a failed one

/** The route's shape in fewer points, never more than `slack` metres from the real line. */
export function thin(coords, slack = 8) {
  if (coords.length < 3) return coords.slice();
  const kx = Math.cos(coords[0][1] * Math.PI / 180) * 111320, ky = 110540, keep = new Uint8Array(coords.length), todo = [[0, coords.length - 1]]; keep[0] = keep[coords.length - 1] = 1;
  while (todo.length) {
    const [a, b] = todo.pop(), [ax, ay] = coords[a], dx = (coords[b][0] - ax) * kx, dy = (coords[b][1] - ay) * ky, len = dx * dx + dy * dy; let far = slack, at = -1;
    for (let i = a + 1; i < b; i++) {
      const x = (coords[i][0] - ax) * kx, y = (coords[i][1] - ay) * ky, t = len ? Math.min(1, Math.max(0, (x * dx + y * dy) / len)) : 0, d = Math.hypot(x - dx * t, y - dy * t);
      if (d > far) { far = d; at = i; }
    }
    if (at > 0) { keep[at] = 1; todo.push([a, at], [at, b]); }
  }
  return coords.filter((_, i) => keep[i]);
}
export const query = line => `[out:json][timeout:25];area[admin_level=2]["ISO3166-1"~"^(${BANNED.join('|')})$"]->.b;.b out ids;node(around:35,${line.map(([lon, lat]) => lat.toFixed(5) + ',' + lon.toFixed(5)).join(',')})[highway=speed_camera]["speed_camera"!="traffic_signals"]->.c;.c out;node.c(area.b);out ids;rel(bn.c)[type=enforcement];out body;node(r);out skel;`;

/** km/h from a tag such as "30 mph" or "50". null when it isn't a plain number. */
const limitOf = s => { const m = /^(\d+)( mph)?$/.exec(s || ''); return m ? +m[1] * (m[2] ? 1.609344 : 1) : null; };

/** The cameras in an answer that watch this route, in the order they're reached. */
export function pick(route, data) {
  const areas = data.elements.filter(e => e.type === 'area').length;
  if (data.remark || areas < BANNED.length) throw new Error('Incomplete answer'); // without every border there's no telling where warnings are allowed
  const nodes = new Map(), banned = new Set(), rels = data.elements.filter(e => e.type === 'relation');
  for (const e of data.elements) if (e.type === 'node') { if (e.lat == null) banned.add(e.id); else nodes.set(e.id, { ...nodes.get(e.id), ...e }); }
  const out = [];
  for (const c of nodes.values()) {
    if (c.tags?.highway !== 'speed_camera' || banned.has(c.id)) continue;
    const coord = [c.lon, c.lat], hit = project(route, coord); if (!(hit.off < 35)) continue;
    const way = bearing(route.coords[hit.i], route.coords[hit.i + 1]), mine = rels.filter(r => r.members.some(m => m.role === 'device' && m.ref === c.id));
    const speed = mine.filter(r => r.tags?.enforcement !== 'traffic_signals');
    if (mine.length && !speed.length) continue; // only watches a red light
    // The map sometimes says which way a camera watches. If it's known and it isn't ours, stay quiet.
    const ways = speed.map(r => {
      const end = role => { const n = nodes.get(r.members.find(m => m.type === 'node' && m.role === role)?.ref); return n && distance([n.lon, n.lat], coord) > 15 ? [n.lon, n.lat] : null; }, from = end('from'), to = end('to');
      return from ? bearing(from, coord) : to ? bearing(coord, to) : null;
    });
    if (ways.length && ways.every(w => w != null && apart(w, way) > 75)) continue;
    // A camera's own direction can mean towards or away from the traffic, so it only rules out roads crossing ours.
    const faces = /^-?\d+(\.\d+)?$/.test(c.tags.direction || '') ? +c.tags.direction : null, off = faces == null ? 0 : apart(((faces % 360) + 360) % 360, way);
    if (!ways.length && Math.min(off, 180 - off) > 65) continue;
    out.push({ id: c.id, coord, along: hit.along, limit: limitOf(c.tags.maxspeed) ?? limitOf(speed.find(r => r.tags?.maxspeed)?.tags.maxspeed), average: speed.some(r => r.tags?.enforcement === 'average_speed') });
  }
  return out.sort((a, b) => a.along - b.along);
}

/** Fetches cameras a stretch at a time as the drive goes on, so a long trip never asks for everything at once. */
export class Cameras {
  constructor(route, changed, ask = q => openMap(q)) { this.route = route; this.changed = changed; this.ask = ask; this.list = []; this.upTo = 0; this.busy = false; this.wait = 0; this.warned = new Set(); }
  async load(along = 0) {
    const { coords, cum } = this.route, end = cum[cum.length - 1];
    if (this.busy || this.upTo >= end || along < this.upTo - EARLY || Date.now() < this.wait) return;
    this.busy = true;
    try {
      const from = Math.max(this.upTo, along - 500), a = Math.max(0, cum.findIndex(c => c > from) - 1); let b = a + 1; while (b < coords.length - 1 && cum[b] - from < REACH) b++;
      const got = pick(this.route, await this.ask(query(thin(coords.slice(a, b + 1)))));
      this.upTo = cum[b]; const had = new Set(this.list.map(c => c.id));
      this.list = [...this.list, ...got.filter(c => !had.has(c.id))].sort((x, y) => x.along - y.along); this.changed(this.list);
    } catch { this.wait = Date.now() + LOST; } finally { this.busy = false; }
  }
  /** The camera to warn about now, once each. Several at one spot, such as one for each direction, count as one. */
  ahead(along, speed) {
    const c = this.list.find(x => x.along > along && x.along - along < Math.max(350, speed * 20) && !this.warned.has(x.id)); if (!c) return null;
    const near = this.list.filter(x => Math.abs(x.along - c.along) < 150), again = near.some(x => this.warned.has(x.id)); near.forEach(x => this.warned.add(x.id));
    return again ? null : c;
  }
}

/** Says when to speak up about speed: a few seconds clearly over the limit, then not again until they've slowed down. */
export class SpeedWatch {
  constructor() { this.over = 0; this.told = false; this.limit = null; this.since = 0; this.last = -Infinity; }
  /** speed in m/s, limit in km/h, miles: whether the limit is signed in mph. True when it's time to say something. */
  check(speed, limit, miles, now = Date.now()) {
    if (limit !== this.limit) { if (this.limit && limit > this.limit) this.told = false; this.limit = limit; this.since = now; this.over = 0; } // a new limit needs a moment to slow down for
    if (!limit || speed == null) { this.over = 0; return false; }
    const by = speed * 3.6 - limit, spare = miles ? 3 * 1.609344 : 5;
    if (by <= spare) { this.over = 0; if (by <= 0.5) this.told = false; return false; }
    if (now - this.since < 6000) return false;
    if (++this.over < 3 || this.told || now - this.last < 30000) return false;
    this.told = true; this.last = now; return true;
  }
}
