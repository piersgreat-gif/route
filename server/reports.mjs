// Shared road reports. No accounts: each phone has a random id, stored here only as a hash.
// Protection against fakes: rate limits, impossible-travel checks, one vote per phone, several phones on one
// connection count once, two "not there" votes remove a report, and phones whose reports keep getting removed
// need someone else to back them up before anyone sees theirs.
// This file holds the rules only: node.mjs runs them on a computer, worker.mjs on Cloudflare.
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';

const MIN = 60e3, HOUR = 60 * MIN;
export const KINDS = { police: HOUR, crash: 1.5 * HOUR, hazard: 3 * HOUR, works: 72 * HOUR, closed: 24 * HOUR };
const LIMITS = { deviceReports: 6, deviceVotes: 40, netWrites: 60 }; // per 10 minutes
const MAX_SPEED = 90; // metres a second between two reports from one phone, about 200 mph

function meters(a, b) {
  const k = Math.cos((a.lat + b.lat) * Math.PI / 360) * 111320;
  return Math.hypot((a.lon - b.lon) * k, (a.lat - b.lat) * 110540);
}
const turn = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const fail = (status, error) => Object.assign(new Error(error), { status });

// A home gets a whole block of IPv6 addresses, so only the part naming the connection counts.
export const connection = ip => {
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [a, b] = ip.split('::'), left = a ? a.split(':') : [], right = b ? b.split(':') : [];
  return [...left, ...Array(Math.max(0, b === undefined ? 0 : 8 - left.length - right.length)).fill('0'), ...right].slice(0, 4).map(x => parseInt(x, 16).toString(16)).join(':');
};

/** db needs exec(sql), all(sql, ...values) and run(sql, ...values), all answering straight away. */
export function createReports({ db, now = Date.now }) {
  db.exec(`CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY, kind TEXT, lat REAL, lon REAL, heading REAL, created INTEGER, expires INTEGER, device TEXT, removed INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS place ON reports(lat, lon);
    CREATE TABLE IF NOT EXISTS votes(report TEXT, device TEXT, net TEXT, there INTEGER, at INTEGER, PRIMARY KEY(report, device));
    CREATE TABLE IF NOT EXISTS devices(device TEXT PRIMARY KEY, bad INTEGER DEFAULT 0, seen INTEGER);
    CREATE TABLE IF NOT EXISTS hits(who TEXT, at INTEGER);
    CREATE INDEX IF NOT EXISTS hit ON hits(who, at);
    CREATE TABLE IF NOT EXISTS salt(value TEXT, at INTEGER);`);
  const prepare = sql => ({ all: (...v) => db.all(sql, ...v), get: (...v) => db.all(sql, ...v)[0], run: (...v) => db.run(sql, ...v) });
  const q = {
    near: prepare('SELECT * FROM reports WHERE removed=0 AND expires>? AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? ORDER BY created DESC LIMIT 400'),
    one: prepare('SELECT * FROM reports WHERE id=? AND removed=0 AND expires>?'),
    add: prepare('INSERT INTO reports(id,kind,lat,lon,heading,created,expires,device) VALUES(?,?,?,?,?,?,?,?)'),
    vote: prepare('INSERT INTO votes VALUES(?,?,?,?,?) ON CONFLICT(report,device) DO UPDATE SET there=excluded.there, net=excluded.net, at=excluded.at'),
    count: prepare('SELECT there, COUNT(DISTINCT device) d, COUNT(DISTINCT net) n FROM votes WHERE report=? GROUP BY there'),
    extend: prepare('UPDATE reports SET expires=MAX(expires,?) WHERE id=?'),
    remove: prepare('UPDATE reports SET removed=1 WHERE id=?'),
    bad: prepare('SELECT bad FROM devices WHERE device=?'),
    judge: prepare('INSERT INTO devices VALUES(?,MAX(0,?),?) ON CONFLICT(device) DO UPDATE SET bad=MAX(0,bad+?), seen=excluded.seen'),
    latest: prepare('SELECT lat, lon, created AS at FROM reports WHERE device=? AND created>? ORDER BY created DESC LIMIT 1'),
  };
  // Connections are stored only as a hash whose secret is thrown away daily, so they can't be traced back to an address.
  function salt() {
    const t = now(), s = db.all('SELECT value, at FROM salt')[0];
    if (s && t - s.at < 24 * HOUR) return s.value;
    const value = randomBytes(32).toString('hex'); db.run('DELETE FROM salt'); db.run('INSERT INTO salt VALUES(?,?)', value, t);
    return value;
  }
  function limit(key, max) {
    const t = now();
    if (db.all('SELECT COUNT(*) AS n FROM hits WHERE who=? AND at>?', key, t - 10 * MIN)[0].n >= max) throw fail(429, 'Too many reports. Try again in a few minutes.');
    db.run('INSERT INTO hits VALUES(?,?)', key, t);
  }
  /** Deletes everything that has served its purpose. Returns whether anything is left that will need it later. */
  function tidy() {
    const t = now();
    db.run('DELETE FROM hits WHERE at<?', t - 10 * MIN);
    db.run('DELETE FROM salt WHERE at<?', t - 24 * HOUR);
    db.run('DELETE FROM votes WHERE report IN (SELECT id FROM reports WHERE expires<?)', t - HOUR);
    db.run('DELETE FROM reports WHERE expires<?', t - HOUR);
    db.run('DELETE FROM devices WHERE seen<?', t - 60 * 24 * HOUR);
    return ['hits', 'reports', 'devices', 'salt'].some(x => db.all(`SELECT 1 FROM ${x} LIMIT 1`).length);
  }

  const tally = id => {
    const c = { yes: 0, no: 0 };
    for (const r of q.count.all(id)) c[r.there ? 'yes' : 'no'] = Math.min(r.d, r.n); // one house with five phones is one voice
    return c;
  };
  const distrusted = device => (q.bad.get(device)?.bad || 0) >= 2;
  const show = r => ({ id: r.id, kind: r.kind, coord: [r.lon, r.lat], heading: r.heading, at: r.created, drivers: tally(r.id).yes });

  function near({ lat, lon }) {
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw fail(400, 'Bad position');
    const dy = 0.2, dx = Math.min(180, dy / Math.max(0.05, Math.cos(lat * Math.PI / 180)));
    return q.near.all(now(), lat - dy, lat + dy, lon - dx, lon + dx).map(r => ({ s: show(r), d: r.device })).filter(x => x.s.drivers >= 2 || !distrusted(x.d)).map(x => x.s);
  }
  function castVote(report, who, there) {
    const before = tally(report.id).yes;
    q.vote.run(report.id, who.device, who.net, there ? 1 : 0, now());
    const c = tally(report.id);
    if (there) {
      q.extend.run(now() + KINDS[report.kind], report.id);
      if (before < 2 && c.yes >= 2) q.judge.run(report.device, 0, now(), -1);
    } else if (c.no >= 2 && c.no >= c.yes) {
      q.remove.run(report.id); q.judge.run(report.device, 1, now(), 1);
      return { removed: true };
    }
    return { report: show(report) };
  }
  function add(b, who) {
    const { kind, coord } = b, [lon, lat] = Array.isArray(coord) ? coord : [];
    const heading = typeof b.heading === 'number' && b.heading >= 0 && b.heading <= 360 ? b.heading : null;
    if (!Object.hasOwn(KINDS, kind)) throw fail(400, 'Unknown kind of report');
    if (typeof lat !== 'number' || typeof lon !== 'number' || !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw fail(400, 'Bad position');
    limit('r' + who.device, LIMITS.deviceReports);
    const p = { lat, lon, at: now() }, prev = q.latest.get(who.device, now() - HOUR);
    if (prev && meters(prev, p) > 300 + MAX_SPEED * (p.at - prev.at) / 1000) throw fail(422, 'That is too far from your last report');
    const twin = q.near.all(now(), lat - 0.003, lat + 0.003, lon - 0.01, lon + 0.01)
      .find(r => r.kind === kind && meters(r, p) < 150 && (r.heading == null || heading == null || turn(r.heading, heading) < 60));
    if (twin) return castVote(twin, who, true); // same thing, so it backs up the first report
    const id = randomUUID();
    q.add.run(id, kind, lat, lon, heading, p.at, p.at + KINDS[kind], who.device);
    q.vote.run(id, who.device, who.net, 1, p.at);
    return { report: show(q.one.get(id, now())) };
  }
  function vote(id, b, who) {
    const r = q.one.get(id, now());
    if (!r) throw fail(404, 'That report has gone');
    if (typeof b.there !== 'boolean') throw fail(400, 'Say whether it is there');
    limit('v' + who.device, LIMITS.deviceVotes);
    if (r.device === who.device) { // taking back your own report, unless others have since backed it up
      if (b.there || tally(id).yes > 1) throw fail(409, 'You reported this one');
      q.remove.run(id); return { removed: true };
    }
    return castVote(r, who, b.there);
  }

  function parse(type, text) {
    if (!/^application\/json/.test(type || '')) throw fail(415, 'Send JSON'); // also blocks other websites
    if (text.length > 2000) throw fail(413, 'Too big');
    let b; try { b = JSON.parse(text); } catch { throw fail(400, 'Bad JSON'); }
    if (!b || typeof b !== 'object' || !/^[\w-]{20,60}$/.test(b.device || '')) throw fail(400, 'Bad request');
    return b;
  }
  /** Answers one /api/ request. */
  function answer({ method, url, type, text = '', ip = '' }) {
    const u = new URL(url, 'http://x');
    try {
      const m = /^\/api\/reports(?:\/([\w-]+)\/vote)?$/.exec(u.pathname);
      if (!m) throw fail(404, 'Not found');
      if (method === 'GET' && !m[1]) return { status: 200, out: { reports: near({ lat: parseFloat(u.searchParams.get('lat')), lon: parseFloat(u.searchParams.get('lon')) }) } };
      if (method !== 'POST') throw fail(405, 'Not allowed');
      const net = createHmac('sha256', salt()).update(connection(ip)).digest('hex').slice(0, 24);
      limit('n' + net, LIMITS.netWrites);
      const b = parse(type, text), who = { net, device: createHash('sha256').update(b.device).digest('hex') };
      return { status: 200, out: m[1] ? vote(m[1], b, who) : add(b, who) };
    } catch (e) { if (!e.status) console.error(e); return { status: e.status || 500, out: { error: e.status ? e.message : 'Something went wrong' } }; }
  }
  return { answer, near, add, vote, tidy };
}
