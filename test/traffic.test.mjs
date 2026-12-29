// node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
globalThis.localStorage = { getItem: () => null, setItem() {} };
const root = new URL('../js/', import.meta.url), json = f => JSON.parse(readFileSync(new URL(f, root)));
globalThis.fetch = async u => ({ ok: true, json: async () => json(String(u).split('/').pop()) });
const { passed, prepare, predict, dayAhead, localTime, roadSpeed } = await import('../js/traffic.js');

const flat = v => String.fromCharCode(35 + Math.round(v / 1.5));
/** A straight road made of short steps, with distances along it. */
function trip(from, to, cls, speed, n = 200) {
  const coords = Array.from({ length: n + 1 }, (_, i) => [from[0] + (to[0] - from[0]) * i / n, from[1] + (to[1] - from[1]) * i / n]), k = Math.cos(from[1] * Math.PI / 180) * 111195, cum = [0];
  for (let i = 1; i <= n; i++) cum.push(cum[i - 1] + Math.hypot((coords[i][0] - coords[i - 1][0]) * k, (coords[i][1] - coords[i - 1][1]) * 111195));
  const m = cum.at(-1);
  return { coords, cum, meters: m, seconds: m / (speed / 3.6), edges: [{ from: 0, to: n, meters: m, speed, cls, density: 0, limit: 0 }] };
}

test('the clock is the road’s own, summer time included', () => {
  assert.deepEqual(localTime('Europe/London', Date.UTC(2026, 6, 6, 7, 30)), { day: 0, hour: 8.5 });
  assert.deepEqual(localTime('Europe/London', Date.UTC(2026, 0, 5, 7, 30)), { day: 0, hour: 7.5 });
  assert.deepEqual(localTime('America/New_York', Date.UTC(2026, 6, 6, 2, 0)), { day: 6, hour: 22 });
});
test('speeds change smoothly through the day and use the right kind of day', () => {
  const s = [99, 90, 81, 69].map(v => flat(v).repeat(24)).join('');
  assert.equal(Math.round(roadSpeed(s, 0, 8)), 99); assert.equal(Math.round(roadSpeed(s, 4, 8)), 90);
  assert.equal(Math.round(roadSpeed(s, 5, 23.9)), 81); assert.equal(Math.round(roadSpeed(s, 6, 0.1)), 69);
  const t = flat(99).repeat(8) + flat(30) + flat(99).repeat(15) + s.slice(24), mid = roadSpeed(t, 0, 8);
  assert.equal(Math.round(roadSpeed(t, 0, 8.5)), 30); assert.ok(mid > 30 && mid < 99);
});
test('only sensors on this road, going this way, count', () => {
  const r = trip([-1, 52], [-1, 52.1], 'motorway', 97), s = flat(60).repeat(96);
  const hits = (...a) => passed(r, r.edges, [{ tz: 'Europe/London', roads: [[...a, s]] }]).length;
  assert.equal(hits(52.05, -1.0002, 0, 'M'), 1);
  assert.equal(hits(52.05, -1.0002, 180, 'M'), 0, 'other direction');
  assert.equal(hits(52.05, -1.002, 0, 'M'), 0, 'parallel road');
  assert.equal(hits(52.05, -1, 90, 'M'), 0, 'crossing road');
  assert.equal(hits(52.05, -1, 0, 'A'), 0, 'other kind of road');
});
test('London and Devon really differ, and rush hour is worse than night', async () => {
  const at = h => new Date(Date.UTC(2026, 0, 6, h, 30)), out = {};
  for (const [name, a, b] of [['Lambeth', [-0.12, 51.43], [-0.113, 51.465]], ['Devon', [-3.9, 50.9], [-3.85, 50.95]]]) {
    const r = await prepare(trip(a, b, 'primary', 40)); assert.ok(r.known > 0.99, name + ' is covered');
    const f = h => predict(r, at(h)).seconds / r.seconds;
    out[name] = { night: f(3), morning: f(8), evening: f(17) };
    assert.ok(out[name].evening > out[name].morning && out[name].morning > out[name].night);
  }
  assert.ok(out.Lambeth.evening - out.Lambeth.night > 1.8 * (out.Devon.evening - out.Devon.night));
  console.log(JSON.stringify(out));
});
test('a motorway sensor counts fully where it is and half further along', async () => {
  const z = json('traffic-roads.json')[0].roads.find(r => r[3] === 'M' && r[2] === 0), k = 0.02; // a real northbound sensor
  const r = await prepare(trip([z[1], z[0] - k], [z[1], z[0] + k], 'motorway', 97)), p = r.pieces.filter(p => p.spot);
  assert.ok(p.some(p => p.trust === 1) && p.some(p => p.trust === 0.5));
});
test('nothing is made up where nothing was measured', async () => {
  const r = await prepare(trip([2.3, 48.85], [2.35, 48.9], 'primary', 40)); assert.equal(r.known, 0);
  for (const h of [3, 8, 17]) assert.ok(Math.abs(predict(r, new Date(Date.UTC(2026, 0, 6, h))).seconds - r.seconds) < 1e-6);
  assert.equal((await prepare(trip([-0.12, 51.43], [-0.113, 51.465], 'residential', 30))).known, 0);
});
test('every measured road is usable and the numbers are sane', () => {
  const zones = json('traffic-roads.json'); assert.equal(zones.length, 3);
  for (const z of zones) for (const [lat, lon, head, cls, s] of z.roads) {
    assert.ok(Math.abs(lat) < 90 && Math.abs(lon) < 180 && head >= 0 && head < 360 && 'MA'.includes(cls)); assert.equal(s.length, 96);
    for (const c of s) { const v = (c.charCodeAt(0) - 35) * 1.5; assert.ok(v >= 1.5 && v < 135, String(v)); }
  }
});
test('a day of predictions is quick enough for a phone', async () => {
  const r = await prepare(trip([-1.9, 52.45], [-1.6, 52.6], 'motorway', 97)), t = performance.now(), a = dayAhead(r, new Date(Date.UTC(2026, 0, 6, 9))), ms = performance.now() - t;
  assert.equal(a.length, 24); assert.ok(ms < 400, ms + ' ms');
});
