// node --test test/cameras.test.mjs   Checks camera and speed warnings on made-up roads, without the internet.
import test from 'node:test';
import assert from 'node:assert/strict';
const kept = new Map();
globalThis.localStorage = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: k => kept.delete(k) };
globalThis.window = { RouteNative: { say() {}, hush() {}, updateState: () => '{}' } };
const { pick, thin, query, Cameras, SpeedWatch, BANNED } = await import('../js/cameras.js');

const at = (e, n = 0) => [-1 + e / (111320 * Math.cos(53 * Math.PI / 180)), 53 + n / 110540];
const straight = (km, step = 100) => { const coords = [], cum = []; for (let m = 0; m <= km * 1000; m += step) { coords.push(at(m)); cum.push(m); } return { mode: 'drive', coords, cum }; }; // due east
const node = (id, p, tags) => ({ type: 'node', id, lon: p[0], lat: p[1], ...(tags && { tags }) }), cam = (id, e, n = 5, tags = {}) => node(id, at(e, n), { highway: 'speed_camera', ...tags });
const areas = BANNED.map((_, i) => ({ type: 'area', id: i + 1 })), answer = (...e) => ({ elements: [...areas, ...e] });
const rel = (id, device, ends, tags) => ({ type: 'relation', id, tags: { type: 'enforcement', enforcement: 'maxspeed', ...tags }, members: [{ type: 'node', ref: device, role: 'device' }, ...Object.entries(ends).map(([role, ref]) => ({ type: 'node', ref, role }))] });
const ids = (...e) => pick(straight(5), answer(...e)).map(c => c.id);

test('cameras on the road are found in order, with their limit', () => {
  const l = pick(straight(5), answer(cam(1, 3000, 5, { maxspeed: '30 mph' }), cam(2, 1000, 5, { maxspeed: '50' }), cam(3, 2000, 5, { maxspeed: 'variable' }), cam(4, 2500, 60)));
  assert.deepEqual(l.map(c => c.id), [2, 3, 1]); assert.equal(Math.round(l[0].along / 10), 100); assert.equal(l[0].limit, 50); assert.equal(l[1].limit, null); assert.ok(Math.abs(l[2].limit - 48.28) < 0.01);
});
test('nothing is shown where warnings are banned, or if a border is missing from the answer', () => {
  assert.deepEqual(ids(cam(1, 1000), cam(2, 2000), { type: 'node', id: 2 }), [1]);
  assert.throws(() => pick(straight(5), { elements: [...areas.slice(1), cam(1, 1000)] }));
  assert.throws(() => pick(straight(5), { ...answer(cam(1, 1000)), remark: 'runtime error' }));
});
test('a camera known to watch the other way, a crossing road or a red light is left out', () => {
  const west = node(10, at(900)), east = node(11, at(1100));
  assert.deepEqual(ids(cam(1, 1000), rel(5, 1, { from: 10 }), west, east), [1]);
  assert.deepEqual(ids(cam(1, 1000), rel(5, 1, { from: 11 }), west, east), []);
  assert.deepEqual(ids(cam(1, 1000), rel(5, 1, { to: 11 }), west, east), [1]);
  assert.deepEqual(ids(cam(1, 1000), rel(5, 1, { from: 11 }), rel(6, 1, { from: 10 }), west, east), [1], 'one that watches both ways stays');
  assert.deepEqual(ids(cam(1, 1000, 5, { direction: '0' })), []); for (const d of ['90', '270', '-250', '120', 'forward']) assert.deepEqual(ids(cam(1, 1000, 5, { direction: d })), [1], d);
  assert.deepEqual(ids(cam(1, 1000), rel(5, 1, {}, { enforcement: 'traffic_signals' })), []);
  assert.equal(pick(straight(5), answer(cam(1, 1000), rel(5, 1, {}, { enforcement: 'average_speed', maxspeed: '80' })))[0].average, true);
});
test('each spot is warned about once, sooner at speed', () => {
  const c = new Cameras(straight(5), () => {}); c.list = [{ id: 1, along: 1000 }, { id: 2, along: 1040 }, { id: 3, along: 2000 }];
  assert.equal(c.ahead(600, 13), null); assert.equal(c.ahead(660, 13).id, 1); for (let m = 670; m < 1600; m += 13) assert.equal(c.ahead(m, 13), null, m + ' m');
  assert.equal(c.ahead(1400, 31).id, 3); assert.equal(c.ahead(1010, 31), null);
});
test('a long drive asks a stretch at a time, and tries again after a failure', async () => {
  const real = Date.now; let t = 1e12, asked = 0, fail = true; Date.now = () => t;
  const c = new Cameras(straight(150), () => {}, async () => { asked++; if (fail) throw new Error('busy'); return answer(cam(asked, c.upTo + 1000)); });
  await c.load(0); await c.load(100); assert.equal(asked, 1); t += 50000; fail = false; await c.load(200); assert.equal(asked, 2); assert.equal(c.list.length, 1);
  await c.load(20000); assert.equal(asked, 2); await c.load(45000); assert.equal(asked, 3); await c.load(100500); await c.load(140000); await c.load(149000); assert.equal(asked, 4); Date.now = real;
});
test('the shape sent is short but never strays from the road', () => {
  const coords = []; for (let i = 0; i <= 2000; i++) coords.push(at(i * 25, 3000 * Math.sin(i / 90))); const s = thin(coords);
  assert.ok(s.length < 300, s.length + ' points'); assert.deepEqual([s[0], s.at(-1)], [coords[0], coords.at(-1)]);
  const kx = 111320 * Math.cos(53 * Math.PI / 180); let j = 0;
  for (const p of coords) { while (j < s.length - 2 && s[j + 1][0] < p[0]) j++; const [a, b] = [s[j], s[j + 1]], dx = (b[0] - a[0]) * kx, dy = (b[1] - a[1]) * 110540, d = Math.abs((p[0] - a[0]) * kx * dy - (p[1] - a[1]) * 110540 * dx) / Math.hypot(dx, dy); assert.ok(d < 8.5, d); }
  assert.ok(query(s).length < 8000);
});
test('speed: a few seconds over, then quiet until they slow down', () => {
  const w = new SpeedWatch(), mph = 0.44704, lim = 30 * 1.609344; let t = 0; const run = (v, secs, l = lim) => { let n = 0; for (let i = 0; i < secs; i++) { t += 1000; if (w.check(v == null ? null : v * mph, l, true, t)) n++; } return n; };
  assert.equal(run(29, 20), 0); assert.equal(run(32, 60), 0, 'barely over'); assert.equal(run(36, 2), 0, 'a moment over'); assert.equal(run(29, 5), 0);
  assert.equal(run(36, 60), 1); assert.equal(run(32, 5) + run(36, 60), 0, 'still going too fast'); run(28, 40); assert.equal(run(36, 10), 1);
  run(28, 40); assert.equal(run(28, 10, lim) + run(40, 60, 0) + run(null, 10), 0, 'no limit or speed known');
});
test('speed: a lower limit gives time to slow down first', () => {
  const w = new SpeedWatch(); let t = 0, first = 0; for (let i = 0; i < 30; i++) w.check(27, 112, false, t += 1000);
  for (let i = 1; i < 20; i++) if (w.check(27, 80, false, t += 1000)) first ||= i; assert.ok(first >= 6 && first <= 10, first + ' s');
});
