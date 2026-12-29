// node --test test/flights.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const f = await import('../js/flights.js');
const { distance } = await import('../js/services.js');

const LHR = { code: 'LHR', coord: [-0.4619, 51.4706] }, JFK = { code: 'JFK', coord: [-73.7789, 40.6398] }, DXB = { code: 'DXB', coord: [55.3644, 25.2528] }, SYD = { code: 'SYD', coord: [151.1772, -33.9461] };
const raw = x => ({ hex: '4006c0', flight: 'BAW117  ', r: 'G-VIIN', t: 'B772', lat: 51, lon: -1, alt_baro: 23575, gs: 358, track: 90, baro_rate: 1000, seen_pos: 5, category: 'A5', squawk: '1000', ...x });

test('reads what the plane sent and leaves the rest empty', () => {
  const p = f.read(raw(), 1e12); assert.equal(p.call, 'BAW117'); assert.equal(p.alt, 23575); assert.equal(p.at, 1e12 - 5000);
  const q = f.read({ hex: 'abc123', lat: 1, lon: 2 }, 1e12); for (const k of ['call', 'reg', 'type', 'alt', 'speed', 'track', 'climb', 'alarm']) assert.equal(q[k], null, k);
  assert.equal(f.read(raw({ squawk: '7700' }), 1e12).alarm, '7700'); assert.equal(f.read(raw({ alt_baro: 'ground' }), 1e12).ground, true);
});
test('leaves out old positions, vehicles and masts', () => {
  for (const x of [{ seen_pos: 61 }, { lat: undefined }, { category: 'C2' }, { t: 'GND' }, { t: 'TWR' }]) assert.equal(f.read(raw(x), 1e12), null);
});
test('moves planes on at their last speed, but not for long and not on the ground', () => {
  const p = f.read(raw({ seen_pos: 0 }), 1e12), go = s => distance(p.coord, f.where(p, 1e12 + s * 1000));
  assert.ok(Math.abs(go(10) - 1842) < 15, go(10)); assert.equal(go(-5), 0); assert.equal(go(45), go(600));
  const g = f.read(raw({ alt_baro: 'ground' }), 1e12); assert.deepEqual(f.where(g, 1e12 + 3e4), g.coord);
});
test('turns ticket numbers into what planes broadcast', () => {
  const all = { BAW: ['BA', 'British Airways'], SHT: ['BA', 'Shuttle'], EZY: ['U2', 'easyJet'], KLM: ['KL', 'KLM'] };
  assert.deepEqual(f.wanted('ba 117', all).calls, ['BA117', 'BAW117', 'SHT117']); assert.deepEqual(f.wanted('BA0117', all).calls, ['BA0117', 'BAW117', 'SHT117']);
  assert.deepEqual(f.wanted('U2 8001', all).calls, ['U28001', 'EZY8001']); assert.deepEqual(f.wanted('klm1023', all), { calls: ['KLM1023'], reg: null });
  assert.equal(f.wanted('g-viin', all).reg, 'G-VIIN'); assert.equal(f.wanted('N793CK', all).reg, 'N793CK'); assert.equal(f.wanted('a', all), null); assert.equal(f.wanted('<script>alert(1)</script>', all), null);
});
test('shows a route only when the plane is really on it', () => {
  const at = (coord, track) => ({ coord, track, ground: false }), sea = [-30, 52.5];
  assert.equal(f.legOf([LHR, JFK], at(sea, 265)).to.code, 'JFK'); assert.equal(f.legOf([LHR, JFK], at(sea, 85)), null, 'flying home');
  assert.equal(f.legOf([LHR, JFK, LHR], at(sea, 85)).to.code, 'LHR', 'there and back'); assert.equal(f.legOf([LHR, JFK], at([10, 45], 180)), null, 'nowhere near');
  assert.equal(f.legOf([LHR, DXB, SYD], at([100, 0], 140)).to.code, 'SYD', 'second part'); assert.equal(f.legOf([LHR, JFK], at([-0.5, 51.47], 90)).to.code, 'JFK', 'just off the runway, facing the wrong way');
});
test('the path starts at take-off and breaks where nobody heard it', () => {
  const t = f.readTrail({ timestamp: 1000, desc: 'BOEING 777', year: '2012', trace: [[0, 50, 0, 30000, 0, 0, 0], [60, 51, 0, 'ground', 0, 0, 0], [100, 51.1, 0, 'ground', 0, 0, 0], [160, 51.2, 0, 2000, 0, 0, 0], [200, 51.3, 0, 5000, 0, 0, 0], [900, 53, 0, 30000, 0, 0, 0], [950, 53.1, 0, 30000, 0, 0, 0]] });
  assert.deepEqual(t.parts.map(p => p.length), [3, 2]); assert.equal(t.seen, 1100e3); assert.equal(t.built, 2012);
  assert.deepEqual(f.readTrail({}).parts, []); assert.equal(f.readTrail({ trace: [[0, 1, 1, 9000, 0, 0, 0], [9, 1, 2, 9000, 0, 0, 2], [20, 1, 3, 9000, 0, 0, 0]] }).parts[0].length, 2, 'a new leg');
});
test('the newest stretch joins on once, and live positions carry it on', () => {
  const j = f.join({ timestamp: 1000, trace: [[0, 50, 0, 1, 0, 0, 0], [60, 51, 0, 1, 0, 0, 0]] }, { timestamp: 1050, trace: [[0, 50.8, 0, 1, 0, 0, 0], [10, 51, 0, 1, 0, 0, 0], [30, 51.5, 0, 1, 0, 0, 0]] });
  assert.deepEqual(j.trace.map(x => [x[0], x[1]]), [[0, 50], [60, 51], [80, 51.5]]); assert.equal(f.join(null, null), null);
  const t = f.readTrail(j); assert.equal(t.end, 1080e3); f.extend(t, { at: 1090e3, coord: [0.1, 52] }); f.extend(t, { at: 1090e3, coord: [9, 9] }); assert.deepEqual(t.parts[0].at(-1), [0.1, 52]); assert.equal(t.parts[0].length, 4);
  f.extend(t, { at: 2000e3, coord: [5, 5] }); assert.equal(t.parts[0].length, 4, 'a long silence is left as a gap');
});
test('lines cross the edge of the map in one piece', () => {
  assert.deepEqual(f.unwrap([[179, 0], [-179, 0], [-178, 0], [179, 0]]), [[179, 0], [181, 0], [182, 0], [179, 0]]);
  const a = f.arc(SYD.coord, [-118.4, 33.9]); assert.ok(a.every((c, i) => !i || Math.abs(c[0] - a[i - 1][0]) < 20)); assert.ok(Math.abs(f.arc(LHR.coord, JFK.coord)[32][1] - 52.4) < 0.6);
});
