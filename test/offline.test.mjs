// Offline directions and search, on a small made-up town. node --test test/offline.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readTile } from '../js/offline-tiles.js';
import { Builder, Network, fromGrid, listPlaces, tidyPlaces, searchPlaces, placesNear } from '../js/offline-graph.js';

const TX = 8031, TY = 5504, at = (x, y) => fromGrid(TX * 4096 + x, TY * 4096 + y);
const road = (geom, p = {}) => ({ type: 2, extent: 4096, props: { class: 'minor', ...p }, geom: [geom] });
const name = (geom, n, c = 'minor') => ({ type: 2, extent: 4096, props: { class: c, name: n }, geom: [geom] });
const net = (tiles, rules) => { const b = new Builder(rules); for (const [x, y, t] of tiles) b.addTile(x, y, t); return new Network(b.finish()); };
const one = (roads, names = [], rules) => net([[TX, TY, { transportation: roads, transportation_name: names }]], rules);
const text = r => r.steps.map(s => s.instruction);
const opts = {};

test('joins roads that meet mid-way, and says the turn and the street', () => {
  const A = [[200, 2000], [3800, 2000]], B = [[2000, 2000], [2000, 200]]; // B touches A where A has no point of its own
  const r = one([road(A), road(B)], [name(A, 'High Street'), name(B, 'Mill Lane')]).route(at(400, 2000), at(2000, 400), 'drive', opts);
  assert.deepEqual(text(r), ['Drive east on High Street', 'Turn left onto Mill Lane', 'You have arrived at your destination']);
  assert.equal(r.steps.at(-1).begin, r.coords.length - 1);
  assert.ok(Math.abs(r.steps.reduce((t, s) => t + s.meters, 0) - r.meters) < 1);
});
test('never goes the wrong way down a one-way street', () => {
  const top = [[500, 500], [3500, 500]], low = [[500, 3500], [3500, 3500]], l = [[500, 500], [500, 3500]], r = [[3500, 500], [3500, 3500]];
  const n = one([road(top, { oneway: 1 }), road(low), road(l), road(r)]);
  assert.ok(n.route(at(700, 500), at(3300, 500), 'drive', opts).meters < 1100);
  assert.ok(n.route(at(3300, 500), at(700, 500), 'drive', opts).meters > 3000); // all the way round
  assert.ok(n.route(at(3300, 500), at(700, 500), 'walk', opts).meters < 1100);
  const back = one([road(top, { oneway: -1 }), road(low), road(l), road(r)]);
  assert.ok(back.route(at(700, 500), at(3300, 500), 'drive', opts).meters > 3000);
});
test('a bridge does not join the road beneath it', () => {
  const under = [[2000, 200], [2000, 3800]], over = [[200, 2000], [3800, 2000]];
  assert.equal(one([road(under), road(over, { brunnel: 'bridge', layer: 1 })]).route(at(400, 2000), at(2000, 400), 'drive', opts).error, 'none');
  assert.ok(one([road(under), road(over)]).route(at(400, 2000), at(2000, 400), 'drive', opts).coords);
});
test('carries on across the edge of a tile, even when the two sides round differently', () => {
  const left = { transportation: [road([[1000, 1000], [4160, 2000]])] }, right = { transportation: [road([[-60, 1961], [3000, 2929]])] };
  const r = net([[TX, TY, left], [TX + 1, TY, right]]).route(at(1100, 1032), at(4096 + 2500, 2790), 'drive', opts);
  assert.ok(r.coords, JSON.stringify(r)); assert.equal(r.steps.length, 2);
});
const ll = (x, y) => { const [lon, lat] = at(x, y); return { lon, lat }; };
test('obeys banned turns, and only-this-way signs', () => {
  const A = [[200, 2000], [3800, 2000]], B = [[2000, 2000], [2000, 200]], C = [[200, 2000], [200, 200], [2000, 200]], roads = [road(A), road(B), road(C)];
  const rule = kind => [{ type: 'relation', id: 1, tags: { restriction: kind }, members: [{ type: 'way', ref: 1, role: 'from' }, { type: 'node', ref: 9, role: 'via' }, { type: 'way', ref: 2, role: 'to' }] },
    { type: 'node', id: 9, ...ll(2000, 2000) }, { type: 'way', id: 1, geometry: [ll(200, 2000), ll(2000, 2000)] }, { type: 'way', id: 2, geometry: [ll(2000, 2000), ll(2000, 200)] }];
  const go = rules => one(roads, [], rules).route(at(1500, 2000), at(2000, 1500), 'drive', opts);
  assert.ok(go().meters < 600); assert.ok(go(rule('no_left_turn')).meters > 1500); assert.ok(go(rule('only_left_turn')).meters < 600);
  const across = (rules, m = 'drive') => one(roads, [], rules).route(at(1500, 2000), at(2500, 2000), m, opts);
  assert.ok(across().meters < 600); assert.notEqual(across(rule('only_left_turn')).meters < 600, true); assert.ok(across(rule('only_left_turn'), 'walk').meters < 600);
});
test('keeps cars off roads closed to them', () => {
  const A = [[200, 2000], [3800, 2000]], roads = [road(A)];
  const rules = [{ type: 'way', id: 1, tags: { highway: 'residential', motor_vehicle: 'no' }, geometry: [ll(200, 2000), ll(3800, 2000)] }];
  assert.ok(one(roads, [], rules).route(at(400, 2000), at(3000, 2000), 'drive', opts).error);
  assert.ok(one(roads, [], rules).route(at(400, 2000), at(3000, 2000), 'bike', opts).coords);
  assert.ok(one([road(A, { access: 'no' })]).route(at(400, 2000), at(3000, 2000), 'drive', opts).error);
});
test('counts roundabout exits, going round the right way', () => {
  const ring = [[1900, 2000], [2000, 1900], [2100, 2000], [2000, 2100], [1900, 2000]]; // clockwise on the map, as in Britain
  const W = [[200, 2000], [1900, 2000]], N = [[2000, 1900], [2000, 200]], E = [[2100, 2000], [3800, 2000]], S = [[2000, 2100], [2000, 3800]];
  const rules = [{ type: 'way', id: 1, tags: { highway: 'primary', junction: 'roundabout' }, geometry: ring.map(p => ll(...p)) }];
  const n = one([road([...ring].reverse(), { class: 'primary' }), road(W), road(N), road(E), road(S)], [name(S, 'South Road'), name(N, 'North Road')], rules);
  assert.match(text(n.route(at(400, 2000), at(2000, 400), 'drive', opts))[1], /1st exit onto North Road/);
  assert.match(text(n.route(at(400, 2000), at(2000, 3600), 'drive', opts))[1], /3rd exit onto South Road/);
});
test('tolls, motorways and ferries stay out when switched off', () => {
  const A = [[200, 2000], [3800, 2000]], B = [[200, 2000], [200, 3800], [3800, 3800], [3800, 2000]];
  for (const [p, k] of [[{ toll: 1 }, 'useTolls'], [{ class: 'motorway' }, 'useHighways']]) {
    const n = one([road(A, p), road(B)]); assert.ok(n.route(at(230, 1990), at(3770, 1990), 'drive', opts).meters < 2000); assert.ok(n.route(at(230, 1990), at(3770, 1990), 'drive', { [k]: false }).meters > 2000);
  }
  assert.ok(one([road(A, { class: 'ferry' }), road([[200, 2000], [200, 1000]]), road([[3800, 2000], [3800, 1000]])]).route(at(200, 1200), at(3800, 1200), 'drive', { useFerries: false }).error);
});
test('sets off the way you are already heading', () => {
  const loop = [[500, 500], [3500, 500], [3500, 3500], [500, 3500], [500, 500]], n = one([road(loop)]);
  assert.ok(n.route(at(2000, 500), at(1500, 500), 'drive', opts).meters < 300);
  assert.match(text(n.route(at(2000, 500), at(3400, 3500), 'drive', { heading: 90 }))[0], /east/);
});
test('finds places by name, closest first, and says nothing it does not know', () => {
  const poi = (x, y, n, c, s) => ({ type: 1, extent: 4096, props: { ...(n && { name: n }), class: c, subclass: s }, geom: [[[x, y]]] });
  const list = tidyPlaces(listPlaces(TX, TY, { place: [{ type: 1, extent: 4096, props: { class: 'village', name: 'Little Hampton' }, geom: [[[100, 100]]] }], poi: [poi(3000, 3000, 'Tesco', 'grocery', 'supermarket'), poi(500, 500, 'Tesco Express', 'grocery', 'convenience'), poi(900, 900, null, 'fuel', 'fuel'), poi(950, 900, 'Plug', 'fuel', 'charging_station'), poi(5, 5, 'Bus Stop', 'bus', 'bus_stop'), poi(-9, 5, 'Next tile', 'shop', 'shop')], transportation_name: [name([[0, 0], [4000, 4000]], 'Church Road')] }));
  assert.deepEqual(searchPlaces(list, 'tesco', at(0, 0)).map(p => p.name), ['Tesco', 'Tesco Express']);
  assert.equal(searchPlaces(list, 'church rd', at(0, 0)).length, 0); assert.equal(searchPlaces(list, 'chur', at(0, 0))[0].kind, 'Street');
  assert.equal(searchPlaces(list, 'tesco', at(0, 0))[0].address, 'Near Little Hampton'); assert.equal(searchPlaces(list, 'zzz', at(0, 0)).length, 0);
  assert.equal(placesNear(list, 'fuel', at(0, 0)).length, 1); assert.equal(placesNear(list, 'ev', at(0, 0))[0].name, 'Plug'); assert.equal(list.some(p => p[0] === 'Bus Stop' || p[0] === 'Next tile'), false);
});
test('reads a map tile', () => {
  const v = n => { const o = []; do { o.push((n & 127) | (n > 127 ? 128 : 0)); n >>>= 7; } while (n); return o; }, len = (f, b) => [f << 3 | 2, ...v(b.length), ...b], s = t => [...new TextEncoder().encode(t)], z = n => v((n << 1) ^ (n >> 31));
  const feature = [...len(2, [0, 0, 1, 1]), 3 << 3, 2, ...len(4, [...v(1 << 3 | 1), ...z(10), ...z(-20), ...v(2 << 3 | 2), ...z(300), ...z(0), ...z(0), ...z(-5)])];
  const layer = [...len(1, s('transportation')), ...len(2, feature), ...len(3, s('class')), ...len(3, s('oneway')), ...len(4, len(1, s('minor'))), ...len(4, [6 << 3, ...z(-1)]), 5 << 3, ...v(4096)];
  assert.deepEqual(readTile(new Uint8Array(len(3, layer)), ['transportation']).transportation, [{ type: 2, props: { class: 'minor', oneway: -1 }, geom: [[[10, -20], [310, -20], [310, -25]]], extent: 4096 }]);
});
