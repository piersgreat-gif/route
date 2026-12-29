// node test/real.mjs [js folder]   Measures the turn-by-turn engine against late, wobbly GPS like a real phone's.
// Prints how far the arrow trails the car, how long wrong turns take to notice, and how often it reroutes for nothing.
import path from 'node:path'; import { pathToFileURL } from 'node:url';
const kept = new Map(); globalThis.localStorage = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: k => kept.delete(k) };
globalThis.window = { RouteNative: { say() {}, hush() {}, updateState: () => '{}' } };
const kx = 111320 * Math.cos(53 * Math.PI / 180), at = (e, n) => [-1 + e / kx, 53 + n / 110540], xyOf = c => [(c[0] + 1) * kx, (c[1] - 53) * 110540], rad = Math.PI / 180;
/** Bends in a run of points, in metres, become gentle curves like a mapped road's. */
function line(...pts) { const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])); return { pts, cum, len: cum.at(-1), at(d) { let i = 0; while (i < pts.length - 2 && cum[i + 1] <= d) i++; const k = Math.min(1, Math.max(0, (d - cum[i]) / (cum[i + 1] - cum[i]))), [a, b] = [pts[i], pts[i + 1]]; return { x: a[0] + (b[0] - a[0]) * k, y: a[1] + (b[1] - a[1]) * k, h: (Math.atan2(b[0] - a[0], b[1] - a[1]) / rad + 360) % 360 }; } }; }
function route(...pts) {
  const xy = [pts[0]], corner = [0]; for (let i = 1; i < pts.length; i++) { const [a, b] = [pts[i - 1], pts[i]], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 60); for (let k = 1; k <= n; k++) xy.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]); corner.push(xy.length - 1); }
  const l = line(...xy), last = xy.length - 1;
  return { mode: 'drive', coords: xy.map(p => at(...p)), cum: l.cum, meters: l.len, seconds: l.len / 12, stops: [], steps: corner.map((b, i) => ({ begin: b, end: corner[i + 1] ?? last, time: (l.cum[corner[i + 1] ?? last] - l.cum[b]) / 12, type: i === corner.length - 1 ? 4 : 10, instruction: 'Turn ' + i, street_names: ['Road ' + i] })) };
}
export async function measure(dir) {
  const { Navigator } = await import(pathToFileURL(path.resolve(dir, 'nav.js')));
  function run({ plan, car, then, v = 12, noise = 4, late = 1, seed = 1, canyon }) {
    let s = seed * 7919 + 13; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647, g = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(6.283 * rnd());
    const real = Date.now; let t = 1e12, d = 0, ex = 0, ey = 0, drive = line(...car), speed = 0, asked = [], trail = [], wrongShown = 0, pending = null, shown = null, out = { arrived: false }; Date.now = () => t;
    const nav = new Navigator(route(...plan), { name: 'End', coord: at(...plan.at(-1)) }, { update: u => { shown = u; }, arrive: () => { out.arrived = true; }, stop() {}, reroute() {}, rerouteFailed() {} });
    nav.fetch = () => { asked.push((t - 1e12) / 1000); return new Promise((ok, no) => { pending = { ok, no, at: t + 700 }; }); };
    const past = []; let glide = null, over = 0; const ticks = [];
    return (async () => {
      for (let n = 0; n < 4000 && !out.arrived && over < 60; n++) { // ten steps a second
        t += 100; const bend = drive.at(Math.min(drive.len, d + speed * 2)).h - drive.at(d).h, want = Math.abs(((bend + 540) % 360) - 180) > 30 ? Math.min(v, 6) : v; speed += Math.max(-.35, Math.min(.25, want - speed)); d += speed / 10; if (d >= drive.len) { d = drive.len; speed = 0; over++; } const p = drive.at(d); past.push({ ...p, speed, t });
        if (glide) { const k = Math.min(1, (t - glide.t) / 950), x = glide.a[0] + (glide.b[0] - glide.a[0]) * k, y = glide.a[1] + (glide.b[1] - glide.a[1]) * k; glide.now = [x, y]; ticks.push({ e: Math.hypot(x - p.x, y - p.y), n, d, along: (p.x - x) * Math.sin(p.h * rad) + (p.y - y) * Math.cos(p.h * rad) }); }
        if (pending && !then && t >= pending.at) { pending.no(new Error('no answer')); pending = null; await new Promise(r => setImmediate(r)); }
        if (pending && t >= pending.at && then) { const { ok } = pending; pending = null; const c = then.shift(); if (c) { ok(route(...c.plan(p))); if (c.car) { drive = line([p.x, p.y], ...c.car); d = 0; } await 0; await 0; await 0; await new Promise(r => setImmediate(r)); } }
        if (n % 10 !== 9 || past.length < late * 10 + 1) continue;
        const f = past[past.length - 1 - late * 10], sig = canyon ? noise * 3 : noise; ex = ex * .9 + g() * sig * .43; ey = ey * .9 + g() * sig * .43; const jump = canyon && rnd() < .02 ? 45 : 0;
        nav.update({ coord: at(f.x + ex + jump, f.y + ey), accuracy: Math.max(4, sig * 1.3) + (jump ? 25 : 0), speed: f.speed, heading: f.speed > 1 ? (f.h + g() * 5 + 360) % 360 : null, at: f.t });
        if (shown?.coord) { const b = xyOf(shown.coord); glide = { a: glide?.now || b, b, t }; }
      }
      Date.now = real; return { ...out, asked, ticks };
    })();
  }
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length, seeds = [1, 2, 3, 4, 5, 6, 7, 8], res = {};
  const each = async (f) => Promise.all([]).then(async () => { const o = []; for (const s of seeds) o.push(await run(f(s))); return o; });
  const straight = [[0, 0], [3000, 0]], trail = async v => mean((await each(s => ({ plan: straight, car: straight, v, seed: s }))).flatMap(o => o.ticks.filter(x => x.n > 200).map(x => x.along)));
  res['arrow behind the car at 30 mph, metres'] = await trail(13.4); res['arrow behind the car at 70 mph, metres'] = await trail(31);
  const notice = async (name, f, from, v) => { const o = await each(f); const w = o.map(x => { const passed = x.ticks.find(k => k.d >= from)?.n / 10; const a = x.asked.find(q => q > passed - 2); return a == null ? Infinity : a - passed; }); res[name + ', seconds to ask (typical / worst)'] = w.sort((a, b) => a - b)[4].toFixed(1) + ' / ' + w.at(-1).toFixed(1); };
  const L = [[0, 0], [1000, 0], [1000, 1500]];
  await notice('missed a right turn', s => ({ plan: L, car: [[0, 0], [4000, 0]], seed: s }), 1000);
  await notice('turned off too early', s => ({ plan: [[0, 0], [3000, 0]], car: [[0, 0], [1000, 0], [1000, 2000]], seed: s, v: 9 }), 1000);
  await notice('missed a right turn, poor GPS 2 s late', s => ({ plan: L, car: [[0, 0], [4000, 0]], seed: s, noise: 12, late: 2 }), 1000);
  await notice('turned off too early, poor GPS 2 s late', s => ({ plan: [[0, 0], [3000, 0]], car: [[0, 0], [1000, 0], [1000, 2000]], seed: s, v: 9, noise: 12, late: 2 }), 1000);
  await notice('took the wrong motorway fork', s => ({ plan: [[0, 0], [3000, 0]], car: [[0, 0], [1000, 0], [3000, 440]], seed: s, v: 29 }), 1000);
  await notice('turned round', s => ({ plan: [[0, 0], [3000, 0]], car: [[0, 0], [1000, 0], [1000, 7], [0, 7]], seed: s, v: 9 }), 1000);
  // a second wrong turn straight after the first reroute
  const twice = await each(s => ({ plan: L, car: [[0, 0], [4000, 0]], seed: s, then: [{ plan: p => [[p.x, p.y], [p.x + 160, 0], [p.x + 160, 1500]] }, { plan: p => [[p.x, p.y], [p.x + 900, 0]] }] }));
  const w2 = twice.map(o => { const first = o.asked[0], f = o.ticks.find(k => k.n / 10 >= first + .7), turn = o.ticks.find(k => k.d >= f.d + 160).n / 10, a = o.asked.find(q => q > first + 1); return a == null ? Infinity : a - turn; }).sort((a, b) => a - b);
  res['second wrong turn right after, seconds to ask (typical / worst)'] = w2[4].toFixed(1) + ' / ' + w2.at(-1).toFixed(1);
  const zig = [[0, 0]]; for (let i = 0; i < 14; i++) zig.push(i % 2 ? [zig.at(-1)[0] + 220, zig.at(-1)[1]] : [zig.at(-1)[0], zig.at(-1)[1] + 220]);
  let km = 0, needless = 0; for (const [canyon, noise] of [[false, 4], [false, 8], [true, 5]]) { const o = await each(s => ({ plan: zig, car: zig, seed: s, canyon, noise })); km += o.length * 3.08; const c = o.reduce((x, y) => x + y.asked.length, 0); needless += c; res[`reroutes for nothing, ${canyon ? 'tall buildings' : noise + ' m GPS'}, 25 km of tight turns`] = c; if (o.some(x => !x.arrived)) res['DID NOT ARRIVE ' + noise] = o.filter(x => !x.arrived).length; }
  return res;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) for (const [k, v] of Object.entries(await measure(process.argv[2] || 'js'))) console.log(k.padEnd(72), typeof v === 'number' ? +v.toFixed(1) : v);
