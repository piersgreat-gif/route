// node --test test/transit.test.mjs   Made-up answers in the timetable service's format, to check how Route reads them.
import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const { readPlan, readBoard, lineName, colours, kindOf } = await import('../js/transit.js');
const T0 = Date.parse('2027-01-04T09:00:00Z'), iso = m => new Date(T0 + m * 60000).toISOString(), spot = (name, lat = 51.75, lon = -1.25, more = {}) => ({ name, lat, lon, tz: 'Europe/London', ...more });
const walk = (a, b, from = 'START', to = 'Stop A') => ({ mode: 'WALK', startTime: iso(a), endTime: iso(b), from: spot(from), to: spot(to), distance: 200 });
const bus = (a, b, more = {}) => ({ mode: 'BUS', startTime: iso(a), endTime: iso(b), scheduledStartTime: iso(a), scheduledEndTime: iso(b), realTime: false, from: spot('Stop A'), to: spot('Stop B', 51.76), routeShortName: '5', headsign: 'Town', agencyName: 'Buses', intermediateStops: [], ...more });
const trip = (...legs) => ({ duration: 1200, startTime: legs[0].startTime, endTime: legs.at(-1).endTime, legs });

test('a journey keeps its order, changes and walking time', () => {
  const { trips: [t] } = readPlan({ itineraries: [trip(walk(0, 4), bus(5, 15), bus(18, 25, { routeShortName: '7' }), walk(25, 27, 'Stop B', 'END'))] });
  assert.deepEqual(t.rides.map(r => r.line), ['5', '7']); assert.equal(t.walk, 360); assert.equal(t.legs.length, 4);
});
test('a timetable time is never called live or on time', () => { const r = readPlan({ itineraries: [trip(bus(5, 15))] }).trips[0].rides[0]; assert.equal(r.live, false); assert.equal(r.lateStart, null); });
test('a tracked bus shows how late it is', () => { const r = readPlan({ itineraries: [trip(bus(8, 19, { realTime: true, scheduledStartTime: iso(5), scheduledEndTime: iso(15) }))] }).trips[0].rides[0]; assert.equal(r.live, true); assert.equal(r.lateStart, 3); assert.equal(r.lateEnd, 4); });
test('cancelled services and walk-only answers are left out', () => { assert.equal(readPlan({ itineraries: [trip(bus(5, 15, { cancelled: true })), trip(walk(0, 20))] }).trips.length, 0); assert.deepEqual(readPlan({}).trips, []); });
test('trains go by who runs them, not an internal code', () => { assert.equal(lineName({ mode: 'REGIONAL_RAIL', displayName: 'CH122900', agencyName: 'Chiltern Railways' }), 'Chiltern Railways'); assert.equal(lineName({ mode: 'SUBWAY', routeShortName: 'Bakerloo' }), 'Bakerloo'); });
test('only real colours get through, with readable text', () => { assert.equal(colours('red;x:url(evil)').bg, '#2f6fc0'); assert.equal(colours('00bfff').ink, '#000000'); assert.equal(colours('003688').ink, '#ffffff'); });
test('each kind has its own sign', () => { assert.deepEqual(['BUS', 'TRAM', 'FERRY', 'REGIONAL_RAIL', 'SUBWAY', 'LONG_DISTANCE', 'HIGHSPEED_RAIL'].map(m => kindOf(m).icon), ['bus', 'tram-front', 'ship', 'train-front', 'train-front', 'train-front', 'train-front']); });

const at = (m, lat, more = {}, place = {}) => ({ mode: 'BUS', routeShortName: '5', headsign: 'Town', realTime: false, place: spot('S', lat, -1.25, { departure: iso(m), scheduledDeparture: iso(m), ...place }), ...more });
test('a stop shows its own buses, not those across the road, nor ones that have gone or only drop off', () => {
  const l = readBoard({ stopTimes: [at(9, 51.75), at(4, 51.75), at(5, 51.7504, { headsign: 'Out' }), at(-5, 51.75), at(6, 51.75, { headsign: 'Ends here' }, { pickupType: 'NOT_ALLOWED' })] }, [-1.25, 51.75], 'bus', T0);
  assert.deepEqual(l.map(s => [s.headsign, (s.at - T0) / 60000]), [['Town', 4], ['Town', 9]]);
});
test('a station shows trains, and says when one is cancelled', () => { const l = readBoard({ stopTimes: [at(2, 51.75), at(3, 51.75, { mode: 'REGIONAL_RAIL', routeShortName: '', agencyName: 'GWR', tripCancelled: true })] }, [-1.25, 51.75], 'rail', T0); assert.equal(l.length, 1); assert.equal(l[0].cancelled, true); });
