// Directions without a connection: turns the roads in saved map tiles into a network and finds the way through it.
// Positions are whole numbers on one world grid, 4096 to a zoom 14 tile, so about 40 cm apart in Britain.
import { readTile, tileX, tileY, lonOf, latOf } from './offline-tiles.js';

const SIZE = 4096, WORLD = 2 ** 26, Z = 26;
export const toGrid = ([lon, lat]) => [tileX(lon, Z), tileY(lat, Z)];
export const fromGrid = (x, y) => [+lonOf(x, Z).toFixed(6), +latOf(y, Z).toFixed(6)];
const metersAt = y => 40075016.7 * Math.cos(latOf(y, Z) * Math.PI / 180) / WORLD; // metres per grid step

const ROADS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service'], OTHER = ['track', 'path', 'ferry'];
const angle = (ax, ay, bx, by) => Math.atan2(ax * by - ay * bx, ax * bx + ay * by) * 180 / Math.PI; // right turns are positive

/** Distance from a point to a segment, and how far along it. */
function near(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy, t = l ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
  return [Math.hypot(px - ax - dx * t, py - ay - dy * t), t];
}
/** Segments filed by square, to find the ones close to a point. */
class Squares {
  constructor(size) { this.size = size; this.m = new Map(); }
  add(ax, ay, bx, by, v, pad = 2) {
    const s = this.size, x1 = Math.floor((Math.max(ax, bx) + pad) / s), y1 = Math.floor((Math.max(ay, by) + pad) / s);
    for (let x = Math.floor((Math.min(ax, bx) - pad) / s); x <= x1; x++) for (let y = Math.floor((Math.min(ay, by) - pad) / s); y <= y1; y++) {
      const k = x * 1048576 + y, l = this.m.get(k); if (l) l.push(v); else this.m.set(k, [v]);
    }
  }
  at(x, y) { return this.m.get(Math.floor(x / this.size) * 1048576 + Math.floor(y / this.size)) || []; }
}

/** Cuts a line to one tile's own square, as neighbouring tiles overlap a little. */
function clip(line, size) {
  const out = []; let cur = null;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1], [bx, by] = line[i], dx = bx - ax, dy = by - ay; let t0 = 0, t1 = 1, ok = dx !== 0 || dy !== 0;
    for (const [p, q] of [[-dx, ax], [dx, size - ax], [-dy, ay], [dy, size - ay]]) {
      if (p === 0) { if (q < 0) ok = false; } else { const r = q / p; if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r); }
    }
    if (!ok || t0 >= t1) { cur = null; continue; }
    const a = [Math.round(ax + dx * t0), Math.round(ay + dy * t0)], b = [Math.round(ax + dx * t1), Math.round(ay + dy * t1)];
    if (!cur || t0 > 0) out.push(cur = [a]);
    cur.push(b); if (t1 < 1) cur = null;
  }
  return out;
}

/** Collects tiles one at a time, then makes the network. */
export class Builder {
  constructor(rules) {
    this.attrs = []; this.attrIds = new Map(); this.nx = []; this.ny = []; this.up = []; this.keys = new Map(); this.border = new Map();
    this.segs = []; // from, to, attribute
    this.ring = new Squares(256); this.ban = new Squares(256); this.turns = [];
    if (rules) this.addRules(rules);
  }
  /** Roundabouts, roads closed to cars and banned turns, which the map tiles leave out. */
  addRules(elements) {
    const ways = new Map(), nodes = new Map(), rel = [];
    for (const e of elements) {
      if (e.type === 'way' && e.geometry) ways.set(e.id, { ...ways.get(e.id), ...e, g: e.geometry.filter(Boolean).map(p => toGrid([p.lon, p.lat])) });
      else if (e.type === 'node') nodes.set(e.id, toGrid([e.lon, e.lat])); else if (e.type === 'relation') rel.push(e);
    }
    for (const w of ways.values()) {
      const t = w.tags || {}, into = /^(roundabout|circular)$/.test(t.junction) ? this.ring : /^(no|private)$/.test(t.motorcar || t.motor_vehicle || t.vehicle) ? this.ban : null;
      if (into) for (let i = 1; i < w.g.length; i++) into.add(...w.g[i - 1], ...w.g[i], [...w.g[i - 1], ...w.g[i]]);
    }
    for (const r of rel) {
      const kind = r.tags['restriction:motorcar'] || r.tags['restriction:motor_vehicle'] || r.tags.restriction || '', via = r.members.filter(m => m.role === 'via');
      if (!/^(no|only)_/.test(kind) || via.length !== 1 || via[0].type !== 'node' || /motorcar|motor_vehicle/.test(r.tags.except || '')) continue;
      const v = nodes.get(via[0].ref); if (!v) continue;
      const away = role => r.members.filter(m => m.role === role && m.type === 'way').map(m => { // which way each road leaves the junction
        const g = ways.get(m.ref)?.g; if (!g) return null;
        const i = g.findIndex(p => Math.hypot(p[0] - v[0], p[1] - v[1]) < 0.5); if (i < 0) return null;
        const l = i === g.length - 1 ? [...g].reverse() : g.slice(i); return heading(l);
      }).filter(Boolean);
      const f = away('from'), t = away('to'); if (f.length && t.length) this.turns.push({ v, f, t, only: kind.startsWith('only') });
    }
  }
  attr(o) { const k = JSON.stringify(o); let i = this.attrIds.get(k); if (i == null) { i = this.attrs.length; this.attrs.push(o); this.attrIds.set(k, i); } return i; }
  find(i) { while (this.up[i] !== i) i = this.up[i] = this.up[this.up[i]]; return i; }
  join(a, b) { a = this.find(a); b = this.find(b); if (a !== b) this.up[b] = a; }

  addTile(tx, ty, tile) {
    const ox = tx * SIZE, oy = ty * SIZE, k = (tile.transportation?.[0]?.extent || SIZE) / SIZE, lines = [];
    this.keys.clear(); // tiles only meet at their edges, which edgeNode looks after, and a big area is a lot to hold
    const names = new Squares(128);
    for (const f of tile.transportation_name || []) {
      const p = f.props, name = p['name:latin'] || p.name || '', ref = String(p.ref || '').replace(/;/g, '/');
      if (name || ref) for (const g of f.geom) for (let i = 1; i < g.length; i++) names.add(...g[i - 1], ...g[i], [...g[i - 1], ...g[i], name, ref, p.class]);
    }
    for (const f of tile.transportation || []) {
      const p = f.props; if (f.type !== 2 || !(ROADS.includes(p.class) || OTHER.includes(p.class)) || p.indoor || p.subclass === 'corridor' || p.subclass === 'platform') continue;
      const o = { c: p.class, s: p.subclass, v: p.service, no: p.access === 'no' || undefined, ft: p.foot, bi: p.bicycle, toll: p.toll ? 1 : undefined, ramp: p.ramp ? 1 : undefined, fast: p.expressway ? 1 : undefined, ow: p.oneway ? 1 : undefined };
      for (let g of f.geom) {
        if (k !== 1) g = g.map(([x, y]) => [x / k, y / k]); if (p.oneway === -1) g = [...g].reverse();
        for (const c of clip(g, SIZE)) if (c.length > 1) lines.push({ g: c, o, level: (p.brunnel === 'bridge' ? 'b' : p.brunnel === 'tunnel' ? 't' : '') + (p.layer || 0) });
      }
    }
    // Find where roads meet. Shared points can have been tidied away on one road or both, so look for near touches and crossings too.
    const grid = new Squares(96), all = [];
    lines.forEach((l, li) => { l.cuts = l.g.map(() => []); for (let i = 1; i < l.g.length; i++) { const s = [...l.g[i - 1], ...l.g[i], li, i, all.length]; all.push(s); grid.add(...l.g[i - 1], ...l.g[i], s); } });
    const cut = (li, i, x, y) => { const g = lines[li].g; if ((x !== g[i - 1][0] || y !== g[i - 1][1]) && (x !== g[i][0] || y !== g[i][1])) lines[li].cuts[i].push([x, y]); };
    lines.forEach((l, li) => l.g.forEach(([x, y], vi) => {
      const end = vi === 0 || vi === l.g.length - 1;
      for (const s of grid.at(x, y)) {
        if (s[4] === li && (s[5] === vi || s[5] === vi + 1)) continue;
        const m = lines[s[4]]; if (!end && m.level !== l.level) continue;
        if ((s[0] === x && s[1] === y) || (s[2] === x && s[3] === y)) continue;
        const [d, t] = near(x, y, s[0], s[1], s[2], s[3]); if (d > 1.5) continue;
        if (Math.hypot(x - s[0], y - s[1]) < 1.5 || Math.hypot(x - s[2], y - s[3]) < 1.5) { // as good as the same point
          const c = Math.hypot(x - s[0], y - s[1]) < 1.5 ? [s[0], s[1]] : [s[2], s[3]]; (l.same ||= []).push([x, y, c[0], c[1], m.level]);
        } else if (t > 0 && t < 1) cut(s[4], s[5], x, y);
      }
    }));
    const seen = new Set();
    for (const cell of grid.m.values()) for (let i = 0; i < cell.length; i++) for (let j = i + 1; j < cell.length; j++) {
      const a = cell[i], b = cell[j]; if (a[4] === b[4] && Math.abs(a[5] - b[5]) < 2) continue;
      if (lines[a[4]].level !== lines[b[4]].level) continue;
      const rx = a[2] - a[0], ry = a[3] - a[1], sx = b[2] - b[0], sy = b[3] - b[1], den = rx * sy - ry * sx; if (!den) continue;
      const t = ((b[0] - a[0]) * sy - (b[1] - a[1]) * sx) / den, u = ((b[0] - a[0]) * ry - (b[1] - a[1]) * rx) / den;
      if (t <= 0 || t >= 1 || u <= 0 || u >= 1) continue;
      const id = a[6] * 1e7 + b[6]; if (seen.has(id)) continue; seen.add(id);
      const x = Math.round(a[0] + rx * t), y = Math.round(a[1] + ry * t);
      cut(a[4], a[5], x, y); cut(b[4], b[5], x, y);
    }
    for (const l of lines) {
      const pts = [];
      l.g.forEach((p, i) => { if (i) { const [ax, ay] = l.g[i - 1]; pts.push(...l.cuts[i].sort((a, b) => Math.hypot(a[0] - ax, a[1] - ay) - Math.hypot(b[0] - ax, b[1] - ay))); } pts.push(p); });
      let last = -1;
      pts.forEach(([x, y], i) => {
        const id = this.node(ox + x, oy + y, l.level);
        if (i === 0 || i === pts.length - 1) this.join(id, this.node(ox + x, oy + y, '*')); // line ends meet whatever is there, at any level
        if ((x === 0 || y === 0 || x === SIZE || y === SIZE)) this.edgeNode(id, ox + x, oy + y, x, y, tx, ty);
        if (last >= 0 && last !== id) this.segs.push(last, id, this.dress(l.o, this.nx[last], this.ny[last], this.nx[id], this.ny[id], names, ox, oy, k));
        last = id;
      });
      for (const [x, y, x2, y2, lv] of l.same || []) this.join(this.node(ox + x, oy + y, l.level), this.node(ox + x2, oy + y2, lv));
    }
  }
  node(x, y, level) {
    const k = x * WORLD + y, l = this.keys.get(k), any = level === '*';
    if (l) { for (const [lv, id] of l) if (lv === level || (any && lv !== '*')) return this.joinAll(l, id, any); } // a line end joins every level at its point
    const id = this.nx.length; this.nx.push(x); this.ny.push(y); this.up.push(id);
    if (l) { if (l.any) this.join(id, l[0][1]); l.push([level, id]); } else { const n = [[level, id]]; n.any = any; this.keys.set(k, n); }
    return id;
  }
  joinAll(l, id, any) { if (any && !l.any) { l.any = true; for (const x of l) this.join(id, x[1]); } return id; }
  /** Adds the name and extra rules to a piece of road. A roundabout's direction comes from the rules, not the tile. */
  dress(o, ax, ay, bx, by, names, ox, oy, k) {
    const x = (ax + bx) / 2, y = (ay + by) / 2, a = { ...o }; let best = 2;
    if (o.c !== 'ferry') for (const s of names.at((x - ox) * k, (y - oy) * k)) {
      const [d] = near((x - ox) * k, (y - oy) * k, s[0], s[1], s[2], s[3]), t = Math.abs(angle(bx - ax, by - ay, s[2] - s[0], s[3] - s[1]));
      if (d < best && (t < 20 || t > 160 || Math.hypot(bx - ax, by - ay) < 8)) { best = d; a.n = s[4] || undefined; a.r = s[5] || undefined; }
    }
    if (ROADS.includes(o.c)) {
      for (const s of this.ring.at(x, y)) { const [d] = near(x, y, ...s); if (d < 4) { const t = Math.abs(angle(bx - ax, by - ay, s[2] - s[0], s[3] - s[1])); if (t < 40 || t > 140) { a.rb = 1; a.ow = t < 90 ? 1 : -1; } } }
      for (const s of this.ban.at(x, y)) { const [d] = near(x, y, ...s), t = Math.abs(angle(bx - ax, by - ay, s[2] - s[0], s[3] - s[1])); if (d < 2 && (t < 20 || t > 160)) a.nc = 1; }
    }
    return this.attr(a);
  }
  /** Each tile rounds the point where a road crosses its edge, so match the two sides up. */
  edgeNode(id, gx, gy, x, y) {
    const put = (key, v) => { const l = this.border.get(key) || []; if (!this.border.has(key)) this.border.set(key, l); for (const [w, other] of l) if (Math.abs(w - v) <= 2) this.join(other, id); l.push([v, id]); };
    if (x === 0 || x === SIZE) put(`x${gx}.${Math.floor(gy / 512)}`, gy);
    if (y === 0 || y === SIZE) put(`y${gy}.${Math.floor(gx / 512)}`, gx);
  }

  /** Rounding can leave a junction as two points under a metre apart, which would read as two turns. Make them one. */
  tighten() {
    const { segs, nx, ny } = this, deg = new Uint16Array(nx.length), used = new Set();
    for (let i = 0; i < segs.length; i += 3) { deg[this.find(segs[i])]++; deg[this.find(segs[i + 1])]++; }
    for (let i = 0; i < segs.length; i += 3) {
      const a = this.find(segs[i]), b = this.find(segs[i + 1]);
      if (a === b || Math.hypot(nx[a] - nx[b], ny[a] - ny[b]) > 2.3 || (deg[a] < 3 && deg[b] < 3) || used.has(a) || used.has(b)) continue;
      const [keep, drop] = deg[a] >= deg[b] ? [a, b] : [b, a]; this.up[drop] = keep; used.add(keep);
    }
  }
  finish() {
    // Every point on the network, then join runs of points between junctions into single edges.
    const { segs, nx, ny } = this, n = nx.length, S = segs.length / 3, seen = new Set(), list = [];
    this.tighten();
    for (let i = 0; i < S; i++) {
      const a = this.find(segs[i * 3]), b = this.find(segs[i * 3 + 1]); let at = segs[i * 3 + 2]; if (a === b) continue;
      const o = this.attrs[at], [c, d] = o.ow === -1 ? [b, a] : o.ow || a < b ? [a, b] : [b, a], k = (c * n + d) * 2 + ROADS.includes(o.c);
      if (seen.has(k)) continue; seen.add(k);
      if (o.ow === -1) { at = this.attr({ ...o, ow: 1 }); list.push(b, a, at); } else list.push(a, b, at);
    }
    const m = list.length / 3, deg = new Uint32Array(n + 1);
    for (let i = 0; i < m; i++) { deg[list[i * 3] + 1]++; deg[list[i * 3 + 1] + 1]++; }
    for (let i = 0; i < n; i++) deg[i + 1] += deg[i];
    const inc = new Uint32Array(m * 2), fill = deg.slice();
    for (let i = 0; i < m; i++) { inc[fill[list[i * 3]]++] = i; inc[fill[list[i * 3 + 1]]++] = i; }
    const plain = v => {
      if (deg[v + 1] - deg[v] !== 2) return false;
      const e = inc[deg[v]], f = inc[deg[v] + 1]; if (e === f || list[e * 3 + 2] !== list[f * 3 + 2]) return false;
      return !this.attrs[list[e * 3 + 2]].ow || (list[e * 3 + 1] === v) !== (list[f * 3 + 1] === v);
    };
    const done = new Uint8Array(m), gx = [], gy = [], E = { a: [], b: [], at: [], start: [], len: [] }, ids = new Map(), X = [], Y = [];
    const nid = v => { let i = ids.get(v); if (i == null) { i = X.length; ids.set(v, i); X.push(nx[v]); Y.push(ny[v]); } return i; };
    const walk = (e, v) => { // follow from junction v along e to the next junction
      const path = [v], at = list[e * 3 + 2]; let cur = v, s = e, forward = list[e * 3] === v;
      for (;;) {
        done[s] = 1; cur = list[s * 3] === cur ? list[s * 3 + 1] : list[s * 3]; path.push(cur);
        if (cur === v || !plain(cur)) break;
        const next = inc[deg[cur]] === s ? inc[deg[cur] + 1] : inc[deg[cur]]; if (done[next]) break; s = next;
      }
      if (this.attrs[at].ow && !forward) path.reverse();
      E.a.push(nid(path[0])); E.b.push(nid(path[path.length - 1])); E.at.push(at); E.start.push(gx.length);
      let d = 0; path.forEach((p, i) => { gx.push(nx[p]); gy.push(ny[p]); if (i) d += Math.hypot(nx[p] - nx[path[i - 1]], ny[p] - ny[path[i - 1]]); });
      E.len.push(d * metersAt(ny[v]));
    };
    for (let v = 0; v < n; v++) if (deg[v + 1] > deg[v] && !plain(v)) for (let j = deg[v]; j < deg[v + 1]; j++) if (!done[inc[j]]) walk(inc[j], v);
    for (let i = 0; i < m; i++) if (!done[i]) walk(i, list[i * 3]); // rings with no junction on them
    E.start.push(gx.length);
    return {
      X: Int32Array.from(X), Y: Int32Array.from(Y), gx: Int32Array.from(gx), gy: Int32Array.from(gy), a: Uint32Array.from(E.a), b: Uint32Array.from(E.b),
      at: Uint32Array.from(E.at), start: Uint32Array.from(E.start), len: Float32Array.from(E.len), attrs: this.attrs, turns: this.turns,
    };
  }
}
/** The way a line sets off, measured a little way along so a kink at the junction doesn't matter. */
function heading(l) {
  let i = 1; while (i < l.length - 1 && Math.hypot(l[i][0] - l[0][0], l[i][1] - l[0][1]) < 30) i++;
  return [l[i][0] - l[0][0], l[i][1] - l[0][1]];
}

/* ---------- finding the way ---------- */
const SPEED = { motorway: [104, 95], trunk: [70, 33], primary: [56, 28], secondary: [50, 26], tertiary: [44, 25], minor: [35, 21], service: [14, 12], ferry: [18, 18] }; // km/h, open country then dense town, set by comparing 26 trips with the live router
const TOP = 104;
export class Network {
  constructor(d) {
    Object.assign(this, d); const n = this.X.length, m = this.a.length;
    this.first = new Uint32Array(n + 1); for (let e = 0; e < m; e++) { this.first[this.a[e] + 1]++; this.first[this.b[e] + 1]++; }
    for (let i = 0; i < n; i++) this.first[i + 1] += this.first[i];
    const f = this.first.slice(); this.out = new Uint32Array(m * 2); // directed edges leaving each junction: even goes a to b, odd the other way
    for (let e = 0; e < m; e++) { this.out[f[this.a[e]]++] = e * 2; this.out[f[this.b[e]]++] = e * 2 + 1; }
    this.squares = new Squares(1024); this.owner = new Uint32Array(this.gx.length); this.town = new Map();
    for (let e = 0; e < m; e++) for (let i = this.start[e] + 1; i < this.start[e + 1]; i++) { this.owner[i] = e; this.squares.add(this.gx[i - 1], this.gy[i - 1], this.gx[i], this.gy[i], i, 0); }
    for (let e = 0; e < m; e++) { const c = this.attrs[this.at[e]].c; if (c === 'minor' || c === 'tertiary' || c === 'secondary' || c === 'primary') { const i = this.start[e], k = this.cell(this.gx[i], this.gy[i]); this.town.set(k, (this.town.get(k) || 0) + 1); } }
    this.groups = {}; this.setTurns();
  }
  cell(x, y) { return Math.floor(x / 2048) * 1048576 + Math.floor(y / 2048); }
  /** 0 in open country to 1 in a dense town, from how many streets are around. */
  dense(e) { const i = (this.start[e] + this.start[e + 1]) >> 1, s = this.town.get(this.cell(this.gx[i], this.gy[i])) || 0, km = 2048 * metersAt(this.gy[i]) / 1000; return Math.min(1, s / km / km / 90); }
  end(s) { return s & 1 ? this.a[s >> 1] : this.b[s >> 1]; }
  begin(s) { return s & 1 ? this.b[s >> 1] : this.a[s >> 1]; }
  /** Points of a directed edge, in the order you travel. */
  points(s) { const e = s >> 1, out = []; for (let i = this.start[e]; i < this.start[e + 1]; i++) out.push([this.gx[i], this.gy[i]]); return s & 1 ? out.reverse() : out; }
  leave(s) { return this.dirs(s)[0]; }
  arrive(s) { return this.dirs(s)[1]; }
  dirs(s) { let d = (this.memo ||= new Map()).get(s); if (!d) { const p = this.points(s), back = heading([...p].reverse()); d = [heading(p), [-back[0], -back[1]]]; this.memo.set(s, d); if (this.memo.size > 400000) this.memo.clear(); } return d; }
  setTurns() {
    this.banned = new Map(); const at = new Map(); for (let i = 0; i < this.X.length; i++) at.set(this.X[i] * WORLD + this.Y[i], i);
    let used = 0;
    for (const t of this.turns) {
      let node = -1, best = 9; const x = Math.round(t.v[0]), y = Math.round(t.v[1]);
      for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) { const n = at.get((x + i) * WORLD + y + j), d = Math.hypot(i, j); if (n != null && d < best) { best = d; node = n; } }
      if (node < 0) continue;
      const outs = [...this.out.subarray(this.first[node], this.first[node + 1])].filter(s => ROADS.includes(this.attrs[this.at[s >> 1]].c));
      const pick = w => { let b = 25, r = -1; for (const s of outs) { const h = this.leave(s), a = Math.abs(angle(h[0], h[1], w[0], w[1])); if (a < b) { b = a; r = s; } } return r; };
      const to = t.t.map(pick).filter(s => s >= 0); if (!to.length) continue;
      for (const w of t.f) {
        const f = pick(w); if (f < 0) continue; used++;
        const set = this.banned.get(f ^ 1) || new Set(); this.banned.set(f ^ 1, set);
        for (const s of t.only ? outs.filter(s => !to.includes(s)) : to) set.add(s);
      }
    }
    this.turnsUsed = used;
  }
  /** Seconds to travel a directed edge and how much a driver would rather not, or null if it isn't allowed. */
  weigh(s, mode, opts) {
    const e = s >> 1, o = this.attrs[this.at[e]], m = this.len[e];
    if (o.c === 'ferry') return opts.useFerries === false ? null : { t: m / 5 + 600, w: 1.2 };
    if (mode === 'drive') {
      if (o.no || o.nc || !SPEED[o.c] || (o.ow && s & 1) || (o.toll && opts.useTolls === false) || (o.c === 'motorway' && opts.useHighways === false)) return null;
      const d = this.dense(e), [open, town] = SPEED[o.c]; let v = open + (town - open) * Math.sqrt(d);
      if (o.ramp) v = Math.min(v, 55); if (o.rb) v = Math.min(v, 30); if (o.fast && o.c !== 'motorway') v += (96 - v) * 0.6;
      return { t: m / v * 3.6, w: o.c === 'service' ? (o.v ? 3 : 1.8) : o.c === 'minor' ? 1.12 : 1 };
    }
    if (mode === 'walk') {
      if (o.no && o.ft !== 'yes' && o.ft !== 'designated' && o.ft !== 'permissive') return null;
      if (/^(no|private)$/.test(o.ft) || o.c === 'motorway' || (o.fast && o.ft == null)) return null;
      return { t: m / 1.4, w: o.c === 'trunk' ? 1.5 : o.c === 'primary' ? 1.15 : 1 };
    }
    const ok = /^(yes|designated|permissive)$/.test(o.bi);
    if (/^(no|private|dismount)$/.test(o.bi) || (o.no && !ok) || o.c === 'motorway' || o.s === 'steps' || (o.ow && s & 1) || (o.fast && !ok)) return null;
    if (o.c === 'path' && !ok && !/^(cycleway|bridleway)$/.test(o.s)) return null;
    return { t: m / (o.c === 'track' || o.s === 'bridleway' ? 2.8 : 4.7), w: o.c === 'trunk' ? 2 : o.c === 'primary' ? 1.4 : o.c === 'secondary' ? 1.15 : o.s === 'cycleway' ? 0.9 : 1 };
  }
  /** Which edges can reach each other, so a trip doesn't start in a cut-off car park. */
  group(mode, opts) {
    const key = mode + [opts.useTolls, opts.useHighways, opts.useFerries].map(x => +(x !== false)).join(''); if (this.groups[key]) return this.groups[key];
    const up = Uint32Array.from(this.X, (_, i) => i), size = new Uint32Array(this.X.length), find = i => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
    for (let e = 0; e < this.a.length; e++) if (this.weigh(e * 2, mode, opts) || this.weigh(e * 2 + 1, mode, opts)) up[find(this.a[e])] = find(this.b[e]);
    for (let i = 0; i < size.length; i++) size[find(i)]++;
    return (this.groups[key] = { find, size });
  }
  /** The closest usable places on the network to a point. */
  snap(coord, mode, opts, limit = 6) {
    const [x, y] = toGrid(coord), mpu = metersAt(y), hit = new Map(), g = this.group(mode, opts);
    for (let r = 0; r <= 4 && !(hit.size && r > 1); r++) for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) {
      if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue;
      for (const k of this.squares.at(x + i * 1024, y + j * 1024)) {
        const e = this.owner[k];
        if (this.attrs[this.at[e]].c === 'ferry' || !(this.weigh(e * 2, mode, opts) || this.weigh(e * 2 + 1, mode, opts))) continue;
        const [d, t] = near(x, y, this.gx[k - 1], this.gy[k - 1], this.gx[k], this.gy[k]), old = hit.get(e), small = g.size[g.find(this.a[e])] < 60;
        const cost = d * mpu + (small ? 400 : 0) + (this.attrs[this.at[e]].v && mode === 'drive' ? 15 : 0);
        if (!old || cost < old.cost) hit.set(e, { e, k, t, cost, off: d * mpu, group: g.find(this.a[e]) });
      }
    }
    const found = [...hit.values()].sort((a, b) => a.cost - b.cost);
    return found.filter(h => h.cost < found[0].cost + 250).slice(0, limit).map(h => { // never quietly start or finish a long way from where you asked
      let d = 0; for (let i = this.start[h.e] + 1; i <= h.k; i++) d += Math.hypot(this.gx[i] - this.gx[i - 1], this.gy[i] - this.gy[i - 1]) * (i === h.k ? h.t : 1);
      const x0 = this.gx[h.k - 1], y0 = this.gy[h.k - 1];
      return { ...h, part: Math.min(1, d * mpu / (this.len[h.e] || 1)), point: [x0 + (this.gx[h.k] - x0) * h.t, y0 + (this.gy[h.k] - y0) * h.t] };
    });
  }
  turnCost(s, next, mode) {
    if ((s ^ 1) === next) return mode === 'drive' ? 90 : 5;
    const v = this.end(s); if (mode !== 'drive' || this.first[v + 1] - this.first[v] < 3) return 0;
    const h = this.arrive(s), l = this.leave(next), a = Math.abs(angle(h[0], h[1], l[0], l[1])), A = this.attrs[this.at[s >> 1]], B = this.attrs[this.at[next >> 1]];
    if (A.rb || B.rb) return A.rb && B.rb ? 0 : 3;
    const up = ROADS.indexOf(B.c) < ROADS.indexOf(A.c) && !A.ramp ? 5 : 0; // giving way to a bigger road
    return (a > 120 ? 12 : a > 50 ? 6 : a > 25 ? 2 : 0.7) + (a > 25 ? up : 0);
  }
  /** The best way between two points, as directed edges, or null. */
  find(from, to, mode, opts = {}) {
    const ends = this.snap(to, mode, opts), starts = this.snap(from, mode, opts);
    if (!ends.length || !starts.length) return { error: 'far' };
    for (const s of starts.slice(0, 3)) for (const t of ends.filter(t => t.group === s.group).slice(0, 2)) { const r = this.astar(s, t, mode, opts); if (r) return r; }
    return null;
  }
  astar(from, to, mode, opts) {
    const N = this.a.length * 2, g = this.cost?.length === N ? this.cost.fill(Infinity) : (this.cost = new Float64Array(N).fill(Infinity)), prev = this.prev?.length === N ? this.prev.fill(-1) : (this.prev = new Int32Array(N).fill(-1));
    const closed = new Uint8Array(N), heap = new Heap(), mpu = metersAt(to.point[1]) * 0.995, top = mode === 'drive' ? TOP / 3.6 : mode === 'walk' ? 1.4 : 4.7 / 0.9;
    const h = v => Math.hypot(this.X[v] - to.point[0], this.Y[v] - to.point[1]) * mpu / top;
    let best = Infinity, last = -1, only = false;
    const against = s => { // setting off the other way from the way you're already moving
      if (opts.heading == null) return 0; const p = s & 1 ? [this.gx[from.k - 1] - this.gx[from.k], this.gy[from.k - 1] - this.gy[from.k]] : [this.gx[from.k] - this.gx[from.k - 1], this.gy[from.k] - this.gy[from.k - 1]], r = opts.heading * Math.PI / 180;
      return Math.abs(angle(Math.sin(r), -Math.cos(r), p[0], p[1])) > 100 ? 300 : 0;
    };
    for (const s of [from.e * 2, from.e * 2 + 1]) {
      const w = this.weigh(s, mode, opts); if (!w) continue; const left = s & 1 ? from.part : 1 - from.part, c = w.t * w.w * left + against(s);
      if (from.e === to.e) { const p = s & 1 ? from.part - to.part : to.part - from.part; if (p >= 0 && w.t * w.w * p + against(s) < best) { best = w.t * w.w * p + against(s); last = s; only = true; } }
      g[s] = c; heap.push(c + h(this.end(s)), s);
    }
    while (heap.size) {
      const f = heap.top(), s = heap.pop(); if (f >= best) break; if (closed[s]) continue; closed[s] = 1;
      const v = this.end(s), ban = mode === 'walk' ? null : this.banned.get(s), dead = this.first[v + 1] - this.first[v] === 1;
      for (let i = this.first[v]; i < this.first[v + 1]; i++) {
        const n = this.out[i]; if ((closed[n] && n >> 1 !== to.e) || ban?.has(n) || ((n ^ 1) === s && !dead && mode === 'drive')) continue; // a crescent can lead back onto itself
        const w = this.weigh(n, mode, opts); if (!w) continue;
        const base = g[s] + this.turnCost(s, n, mode);
        if (n >> 1 === to.e) { const c = base + w.t * w.w * (n & 1 ? 1 - to.part : to.part); if (c < best) { best = c; last = n; only = false; (this.goal ||= {}).prev = s; } }
        if (closed[n]) continue; const c = base + w.t * w.w; if (c < g[n]) { g[n] = c; prev[n] = s; heap.push(c + h(this.end(n)), n); }
      }
    }
    if (last < 0) return null;
    const path = [last]; if (!only) for (let s = this.goal.prev; s >= 0; s = prev[s]) path.push(s);
    return { path: path.reverse(), from, to, mode };
  }

  /* ---------- turning a path into directions ---------- */
  label(o) { const n = o.c === 'motorway' ? [o.r, o.n] : [o.n, o.r]; return n.filter(Boolean); }
  describe(found, opts = {}) {
    const { path, from, to, mode } = found, coords = [], at = [], secs = []; // where each edge starts along the line, and how long it takes
    const line = []; let highway = false, toll = false, ferry = false;
    path.forEach((s, i) => {
      let p = this.points(s); const w = this.weigh(s, mode, opts), cut = (snap, keepAfter) => { const k = s & 1 ? this.start[(s >> 1) + 1] - 1 - snap.k + 1 : snap.k - this.start[s >> 1]; return keepAfter ? [snap.point, ...p.slice(k)] : [...p.slice(0, k), snap.point]; };
      let share = 1; const f0 = s & 1 ? 1 - from.part : from.part, t0 = s & 1 ? 1 - to.part : to.part;
      if (i === 0 && i === path.length - 1) { const A = cut(from, true), k = p.length - (A.length - 1), kt = s & 1 ? this.start[(s >> 1) + 1] - to.k : to.k - this.start[s >> 1]; p = [from.point, ...p.slice(k, kt), to.point]; share = t0 - f0; } else if (i === 0) { p = cut(from, true); share = 1 - f0; } else if (i === path.length - 1) { p = cut(to, false); share = t0; }
      at.push(Math.max(0, line.length - 1)); for (const q of line.length ? p.slice(1) : p) line.push(q);
      secs.push(w.t * share + (i ? this.turnCost(path[i - 1], s, mode) : 0));
      const o = this.attrs[this.at[s >> 1]]; highway ||= o.c === 'motorway'; toll ||= !!o.toll; ferry ||= o.c === 'ferry';
    });
    if (line.length < 2) line.push(line[0]);
    for (const q of line) coords.push(fromGrid(q[0], q[1]));
    const O = i => this.attrs[this.at[path[i] >> 1]], steps = [], end = coords.length - 1;
    const nameAfter = (i, reach = 150) => { let d = 0; for (let j = i; j < path.length && d < reach; j++) { const l = this.label(O(j)); if (l.length) return l; d += this.len[path[j] >> 1]; } return []; };
    const beyond = i => { for (let j = i; j < path.length; j++) if (!O(j).ramp) return this.label(O(j))[0] || ''; return ''; }; // where a slip road leads
    const add = (i, type, text, names) => steps.push({ type, instruction: text, street_names: names?.length ? names : undefined, begin: at[i], edge: i });
    const c = line.length > 1 ? heading(line) : [0, -1], compass = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(((Math.atan2(c[0], -c[1]) * 180 / Math.PI + 360) % 360) / 45) % 8];
    const n0 = nameAfter(0, 60); add(0, 1, `${{ drive: 'Drive', walk: 'Walk', bike: 'Cycle' }[mode]} ${compass}${n0[0] ? ' on ' + n0[0] : ''}`, n0);
    const allowed = (v, not) => [...this.out.subarray(this.first[v], this.first[v + 1])].filter(s => s >> 1 !== not && this.weigh(s, mode, opts));
    for (let i = 1; i < path.length; i++) {
      const s = path[i - 1], n = path[i], a = O(i - 1), b = O(i), v = this.end(s);
      if (b.rb && mode !== 'walk') {
        if (a.rb) continue;
        let j = i, exits = 0; while (j < path.length && O(j).rb) { if (j + 1 < path.length) for (const x of allowed(this.end(path[j]), path[j] >> 1)) { const o = this.attrs[this.at[x >> 1]]; if (!o.rb && (o.c !== 'service' || x === path[j + 1])) exits++; } j++; }
        const names = nameAfter(j, 80), nth = exits + (['th', 'st', 'nd', 'rd'][exits % 100 > 10 && exits % 100 < 14 ? 0 : exits % 10] || 'th');
        if (j < path.length) { add(i, 26, `At the roundabout, take the ${nth} exit${names[0] ? ' onto ' + names[0] : ''}`, names); steps[steps.length - 1].roundabout_exit_count = exits; add(j, 27, `Leave the roundabout${names[0] ? ' onto ' + names[0] : ''}`, names); } else add(i, 26, 'Enter the roundabout', names);
        i = j; continue;
      }
      if (b.c === 'ferry' && a.c !== 'ferry') { add(i, 28, 'Take the ferry', []); continue; }
      if (a.c === 'ferry' && b.c !== 'ferry') { const l = nameAfter(i); add(i, 29, `Leave the ferry${l[0] ? ' onto ' + l[0] : ''}`, l); continue; }
      const h = this.arrive(s), l = this.leave(n), t = angle(h[0], h[1], l[0], l[1]), side = t > 0 ? 'right' : 'left', A = Math.abs(t), names = nameAfter(i, 60), R = t > 0;
      const others = allowed(v, s >> 1).filter(x => x !== n).map(x => { const d = this.leave(x); return { x, o: this.attrs[this.at[x >> 1]], t: angle(h[0], h[1], d[0], d[1]) }; });
      if ((s ^ 1) === n) { add(i, R ? 12 : 13, 'Make a U-turn', names); continue; }
      if (mode === 'drive' && b.ramp && !a.ramp && (a.c === 'motorway' || a.fast || (a.ow && A < 40)) && others.length) { const to = beyond(i); add(i, R ? 20 : 21, `Take the exit on the ${side}${to ? ' for ' + to : ''}`, to ? [to] : []); continue; }
      if (mode === 'drive' && a.ramp && !b.ramp && A < 40 && (b.c === 'motorway' || b.ow)) { const inc = [...this.out.subarray(this.first[v], this.first[v + 1])].some(x => x >> 1 !== s >> 1 && x >> 1 !== n >> 1 && !this.attrs[this.at[x >> 1]].ramp); if (inc) { add(i, 25, `Merge onto ${names[0] || 'the road'}`, names); continue; } }
      if (!others.length && !(A > 60 && names[0] && names[0] !== this.label(a)[0])) continue; // the road just bends
      const rival = others.filter(x => Math.abs(x.t) < 45 && x.o.c !== 'service' && x.o.c !== 'path' && x.o.c !== 'track');
      const same = names[0] && this.label(a).some(x => names.includes(x));
      if (A < 45) {
        const straighter = rival.some(x => Math.abs(x.t) < A - 5), split = rival.length && b.ow && a.ow;
        if (!b.ramp && (same || !a.ramp) && rival.every(x => x.o.ramp || !ROADS.includes(x.o.c))) continue; // carrying on past an exit
        if (same && !straighter) continue;
        if (split) { const right = rival.every(x => x.t < t), left = rival.every(x => x.t > t); if (right || left) add(i, right ? 23 : 24, `Keep ${right ? 'right' : 'left'}${b.ramp && beyond(i) ? ' for ' + beyond(i) : names[0] ? ' for ' + names[0] : ''}`, names); continue; }
        if (!straighter || same || A < 12) continue;
        add(i, R ? 9 : 16, `Bear ${side}${names[0] ? ' onto ' + names[0] : ''}`, names); continue;
      }
      if (same && A < 60 && !rival.length) continue; // the main road bends and you stay on it
      const to = b.ramp ? beyond(i) : '';
      add(i, A > 135 ? (R ? 11 : 14) : (R ? 10 : 15), `Turn ${A > 135 ? 'sharp ' : ''}${side}${to ? ' for ' + to : same ? ' to stay on ' + names[0] : names[0] ? ' onto ' + names[0] : ''}`, names);
    }
    const cum = [0]; for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]) * metersAt(line[i][1]));
    steps.push({ type: 4, instruction: 'You have arrived at your destination', begin: end, edge: path.length });
    steps.forEach((s, i) => {
      const next = steps[i + 1]; s.end = next ? next.begin : end; s.meters = cum[s.end] - cum[s.begin]; s.length = s.meters;
      s.time = next ? secs.slice(s.edge, next.edge).reduce((t, x) => t + x, 0) : 0; delete s.edge;
      s.verbal_transition_alert_instruction = s.verbal_pre_transition_instruction = s.instruction + '.';
    });
    return { coords, steps, meters: cum[cum.length - 1], seconds: secs.reduce((t, x) => t + x, 0), toll, ferry, highway };
  }
  /** Directions between two points: { coords, steps, ... }, or { error: 'none' | 'far' }. */
  route(from, to, mode, opts = {}) {
    const f = this.find(from, to, mode, opts); if (!f) return { error: 'none' }; if (f.error) return f;
    return this.describe(f, opts);
  }
}

class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  top() { return this.k[0]; }
  push(k, v) { const K = this.k, V = this.v; let i = K.length; K.push(k); V.push(v); while (i) { const p = (i - 1) >> 1; if (K[p] <= k) break; K[i] = K[p]; V[i] = V[p]; i = p; } K[i] = k; V[i] = v; }
  pop() {
    const K = this.k, V = this.v, r = V[0], k = K.pop(), v = V.pop(), n = K.length; if (!n) return r;
    let i = 0; for (;;) { let c = i * 2 + 1; if (c >= n) break; if (c + 1 < n && K[c + 1] < K[c]) c++; if (K[c] >= k) break; K[i] = K[c]; V[i] = V[c]; i = c; } K[i] = k; V[i] = v; return r;
  }
}

/* ---------- searching a saved area ---------- */
const DULL = new Set(['bus', 'gate', 'lift_gate', 'bollard', 'entrance', 'recycling', 'waste_basket', 'bicycle_parking', 'shelter', 'toilets', 'information', 'drinking_water', 'subway_entrance']);
const KINDS = {
  fuel: p => p.subclass === 'fuel', food: p => /^(restaurant|fast_food)$/.test(p.class), coffee: p => p.class === 'cafe', grocery: p => /^(supermarket|convenience)$/.test(p.subclass), parking: p => p.class === 'parking' && p.subclass === 'parking',
  ev: p => p.subclass === 'charging_station', hotel: p => p.class === 'lodging', atm: p => p.class === 'atm', pharmacy: p => p.class === 'pharmacy', hospital: p => p.class === 'hospital' && p.subclass === 'hospital',
};
export const OFFLINE_KINDS = Object.keys(KINDS);
/** Named places, shops and streets from one tile: [name, kind, x, y, sort, category]. sort: 0 town or village, 1 place, 2 street. */
export function listPlaces(tx, ty, tile) {
  const out = [], ox = tx * SIZE, oy = ty * SIZE, name = p => p['name:latin'] || p.name_en || p.name || '', inside = ([x, y]) => x >= 0 && y >= 0 && x < SIZE && y < SIZE;
  const pretty = s => { const t = String(s || '').replace(/_/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1); };
  for (const f of tile.place || []) { const c = f.geom[0]?.[0]; if (c && inside(c) && name(f.props) && !/^(country|state|province|continent)$/.test(f.props.class)) out.push([name(f.props), pretty(f.props.class), ox + c[0], oy + c[1], 0, '']); }
  for (const f of tile.poi || []) {
    const c = f.geom[0]?.[0], p = f.props, cat = OFFLINE_KINDS.find(k => KINDS[k](p)) || '';
    if (!c || !inside(c) || DULL.has(p.class) || DULL.has(p.subclass) || (!name(p) && !cat)) continue;
    out.push([name(p), pretty(p.subclass || p.class), ox + c[0], oy + c[1], 1, cat]);
  }
  const streets = new Map();
  for (const f of tile.transportation_name || []) {
    const n = name(f.props); if (!n || f.props.class === 'ferry') continue;
    for (const g of f.geom) for (const c of clip(g, SIZE)) { const old = streets.get(n), mid = c[c.length >> 1]; if (!old || c.length > old.n) streets.set(n, { n: c.length, mid }); }
  }
  for (const [n, s] of streets) out.push([n, 'Street', ox + s.mid[0], oy + s.mid[1], 2, '']);
  return out;
}
const norm = s => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’.]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const apart = (a, b) => Math.hypot(a[2] - b[2], a[3] - b[3]) * metersAt(a[3]);
export function tidyPlaces(list) { // a street or town can appear in several tiles
  const seen = new Map(), out = [];
  for (const p of list) { const k = p[4] + norm(p[0]) + (p[0] ? '' : p[2] + ',' + p[3]), had = seen.get(k) || []; if (!had.length) seen.set(k, had); if (p[0] && had.some(h => apart(h, p) < (p[4] === 2 ? 1800 : p[4] ? 30 : 4000))) continue; had.push(p); out.push(p); }
  return out;
}
export function searchPlaces(list, q, at, limit = 15) {
  const words = norm(q).split(' '), want = norm(q), here = at && toGrid(at), hits = []; if (!want) return [];
  for (const p of list) {
    if (!p[0]) continue; const n = norm(p[0]), t = n.split(' '); if (!words.every(w => t.some(x => x.startsWith(w)))) continue;
    const d = here ? apart([0, 0, ...here], p) : 0; hits.push({ p, d, fit: (n === want ? 0 : n.startsWith(want) ? 1 : 2) + (p[4] === 0 && n === want ? -1 : 0) });
  }
  return hits.sort((a, b) => a.fit - b.fit || a.d - b.d).slice(0, limit).map(h => place(list, h.p));
}
export function placesNear(list, cat, at, limit = 40) {
  const here = toGrid(at); return list.filter(p => p[5] === cat).map(p => ({ p, d: apart([0, 0, ...here], p) })).filter(x => x.d < 12000).sort((a, b) => a.d - b.d).slice(0, limit).map(x => place(list, x.p));
}
function place(list, p) { // addresses aren't in the saved map, so say which town or village it's closest to
  let best = null, d = 6000; for (const t of list) if (t[4] === 0 && t !== p && t[1] !== 'Isolated dwelling') { const x = apart(t, p); if (x < d) { d = x; best = t; } }
  return { name: p[0], kind: p[1], coord: fromGrid(p[2], p[3]), address: best && p[4] ? 'Near ' + best[0] : '' };
}
