// node --test test/nav.test.mjs   Checks the turn-by-turn engine on made-up roads, without the internet.
import test from 'node:test';
import assert from 'node:assert/strict';
const kept = new Map();
globalThis.localStorage = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: k => kept.delete(k) };
globalThis.window = { RouteNative: { say() {}, hush() {}, updateState: () => '{}' } };
const { Navigator } = await import('../js/nav.js');

const at = (e, n) => [-1 + e / (111320 * Math.cos(53 * Math.PI / 180)), 53 + n / 110540];
/** A route through points given in metres east and north, with a turn at each corner. */
function road(...pts) {
  const xy = [pts[0]]; for (let i = 1; i < pts.length; i++) { const [a, b] = [pts[i - 1], pts[i]], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 50); for (let k = 1; k <= n; k++) xy.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]); }
  const cum = [0]; for (let i = 1; i < xy.length; i++) cum.push(cum[i - 1] + Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]));
  const corner = pts.map(p => xy.findIndex(q => q[0] === p[0] && q[1] === p[1])), last = xy.length - 1; corner[corner.length - 1] = last;
  const steps = corner.map((b, i) => ({ begin: b, end: corner[i + 1] ?? last, time: ((cum[corner[i + 1] ?? last] - cum[b]) / 12), type: i === corner.length - 1 ? 4 : 10, instruction: 'Turn ' + i, street_names: ['Road ' + i] }));
  return { mode: 'drive', coords: xy.map(p => at(...p)), cum, meters: cum[last], seconds: cum[last] / 12, steps, stops: [] };
}
/** Drives through points in metres, one fix a second, and reports what the engine did. */
function drive(route, line, { speed = 12, heading = true, wobble = 0, accuracy = 6 } = {}) {
  const real = Date.now; let t = 1e12; Date.now = () => t;
  const out = { asked: [], shown: [], arrived: false }, nav = new Navigator(route, { name: 'End', coord: route.coords.at(-1) }, { update: u => out.shown.push(u), arrive: () => { out.arrived = true; }, stop() {}, reroute() {}, rerouteFailed() {} });
  nav.fetch = () => { out.asked.push(out.shown.length); return new Promise(() => {}); };
  const legs = road(...line); let n = 0;
  for (let d = 0; d < legs.meters && !out.arrived; d += speed) {
    t += 1000; n++; let i = legs.cum.findIndex(c => c > d) - 1; const a = legs.coords[i], b = legs.coords[i + 1], k = (d - legs.cum[i]) / (legs.cum[i + 1] - legs.cum[i]);
    const kx = Math.cos(53 * Math.PI / 180), h = (Math.atan2((b[0] - a[0]) * kx, b[1] - a[1]) * 180 / Math.PI + 360) % 360, w = wobble * Math.sin(n * 1.7);
    nav.update({ coord: [a[0] + (b[0] - a[0]) * k + w / 67000, a[1] + (b[1] - a[1]) * k + w / 110540], accuracy, speed, heading: heading ? h : null });
  }
  Date.now = real; return out;
}
const L = [[0, 0], [2000, 0], [2000, 1500]];

test('an ordinary drive arrives without rerouting, wobbly GPS or not', () => {
  for (const wobble of [0, 15, 25]) { const o = drive(road(...L), L, { wobble, accuracy: 6 + wobble }); assert.equal(o.arrived, true); assert.deepEqual(o.asked, [], 'wobble ' + wobble); }
});
test('going the wrong way along the route is noticed, from the start or part way', () => {
  const turned = drive(road(...L), [[0, 0], [1000, 0], [0, 0]]); assert.ok(turned.asked.length); const secs = turned.asked[0] - 1000 / 12; assert.ok(secs > 0 && secs < 12, secs + ' s after turning round');
  const start = drive(road(...L), [[900, 0], [0, 0]]); assert.ok(start.asked[0] < 12, start.asked[0] + ' s'); assert.ok(start.shown.some(u => u.back));
});
test('it is noticed on phones that give no heading, too', () => { const o = drive(road(...L), [[0, 0], [1000, 0], [0, 0]], { heading: false }); assert.ok(o.asked[0] - 1000 / 12 < 20, o.asked[0]); });
test('a missed turn is noticed within a few seconds', () => { const o = drive(road(...L), [[0, 0], [3000, 0]]); const secs = o.asked[0] - 2000 / 12; assert.ok(secs > 0 && secs < 10, secs + ' s'); });
test('one stray fix changes nothing', () => {
  const r = road(...L), real = Date.now; let t = 1e12, asked = 0, last; Date.now = () => t;
  const nav = new Navigator(r, { name: 'End', coord: r.coords.at(-1) }, { update: u => { last = u; }, arrive() {}, stop() {} }); nav.fetch = () => { asked++; return new Promise(() => {}); };
  for (let i = 0; i < 40; i++) { t += 1000; nav.update({ coord: at(i * 12, i === 20 ? 400 : 0), accuracy: 6, speed: 12, heading: 90 }); }
  Date.now = real; assert.equal(asked, 0); assert.ok(Math.abs(last.along - 39 * 12) < 5);
});
test('where the route passes the same place twice, it stays on the right pass', () => {
  const there = [[0, 0], [1500, 0], [1500, 600], [1520, 600], [1520, 12], [0, 12]], o = drive(road(...there), there, { wobble: 8 }); assert.equal(o.arrived, true); assert.deepEqual(o.asked, []);
  const along = o.shown.filter(u => u.along != null).map(u => u.along); for (let i = 1; i < along.length; i++) assert.ok(along[i] - along[i - 1] < 60 && along[i] - along[i - 1] > -30, `jumped from ${along[i - 1]} to ${along[i]}`);
});
