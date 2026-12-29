// node --test test/drive.test.mjs   Guards against what went wrong on the first real drive: lag, slow rerouting and loose parking.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { measure } from './real.mjs';
const r = await measure(fileURLToPath(new URL('../js', import.meta.url))); const { ParkWatch } = await import('../js/parking.js'), { distance } = await import('../js/services.js');
const of = k => Object.entries(r).filter(([n]) => n.startsWith(k)), worst = k => of(k).map(([n, v]) => [n, +String(v).split('/').at(-1)]);

test('the arrow is where the car is, even with GPS a second late', () => { const l = of('arrow'); assert.equal(l.length, 2); for (const [n, v] of l) assert.ok(Math.abs(v) < 5, n + ' ' + v); });
test('wrong turns are noticed within seconds', () => { let n = 0; for (const k of ['missed', 'turned', 'took', 'second']) for (const [name, s] of worst(k)) { n++; assert.ok(s < (/poor/.test(name) ? 9 : 6), name + ' ' + s); } assert.equal(n, 7); });
test('poor GPS rarely reroutes for nothing, and every drive arrives', () => { const l = of('reroutes'); assert.equal(l[0][1], 0); assert.ok(l[1][1] <= 2 && l[2][1] <= 5, JSON.stringify(l)); assert.equal(of('DID NOT').length, 0); });

const spot = [-1, 53], at = (e, n) => [-1 + e / 67000, 53 + n / 110540];
let s = 5; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647, g = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(6.283 * rnd());
const fix = (e, n, speed, accuracy = 8) => ({ coord: at(e + g() * accuracy / 2, n + g() * accuracy / 2), accuracy, speed });
test('parking averages the fixes, and one wild reading barely moves it', () => {
  const p = new ParkWatch(); for (let i = 0; i < 10; i++) p.add(fix(-100 + i * 10, 0, 10)); assert.equal(p.spot, null);
  for (let i = 0; i < 30; i++) p.add(i === 12 ? { coord: at(45, 0), accuracy: 60, speed: 0 } : fix(0, 0, 0.1)); assert.ok(distance(p.spot.coord, spot) < 3, distance(p.spot.coord, spot)); assert.equal(p.left, false);
});
test('waiting at a barrier and then parking further on gives the last place', () => { const p = new ParkWatch(); for (let i = 0; i < 20; i++) p.add(fix(-60, 0, 0)); for (let i = 0; i < 15; i++) p.add(fix(-60 + i * 4, 0, 4)); for (let i = 0; i < 15; i++) p.add(fix(0, 0, 0)); assert.ok(distance(p.spot.coord, spot) < 4); });
test('a slow shuffle into the next space counts too', () => { const p = new ParkWatch(); for (let i = 0; i < 10; i++) p.add(fix(-30, 0, 0, 5)); for (let i = 0; i < 6; i++) p.add(fix(-30 + i * 5, 0, 1.8, 5)); for (let i = 0; i < 15; i++) p.add(fix(0, 0, 0, 5)); assert.ok(distance(p.spot.coord, spot) < 4); });
test('walking off doesn’t drag the car along', () => { const p = new ParkWatch(); for (let i = 0; i < 12; i++) p.add(fix(0, 0, 0)); for (let i = 0; i < 60; i++) p.add(fix(i * 1.4, 0, 1.4)); for (let i = 0; i < 20; i++) p.add(fix(84, 0, 0)); assert.equal(p.left, true); assert.ok(distance(p.spot.coord, spot) < 4); });
test('driving off again starts over', () => { const p = new ParkWatch(); for (let i = 0; i < 12; i++) p.add(fix(0, 0, 0)); p.add(fix(30, 0, 9)); assert.equal(p.spot, null); });
