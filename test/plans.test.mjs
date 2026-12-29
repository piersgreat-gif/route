// node --test test/plans.test.mjs   Made-up events and trips, to check when Route says to leave and which place it picks.
import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const { nextWork, readEvents, leaveBy, matches, findPlace, startFor } = await import('../js/plans.js');
const MIN = 60000, at = (d, h, m = 0) => +new Date(2027, 0, d, h, m); // 4 January 2027 is a Monday
const week = { workAt: '09:00', days: [0, 1, 2, 3, 4] };

test('work is the next working day within 24 hours', () => {
  assert.equal(nextWork(week, at(4, 7)), at(4, 9)); assert.equal(nextWork(week, at(4, 20)), at(5, 9));
  assert.equal(nextWork(week, at(4, 9)), at(5, 9)); assert.equal(nextWork(week, at(8, 10)), null); // Friday, so nothing until Monday
  assert.equal(nextWork(week, at(10, 20)), at(11, 9)); assert.equal(nextWork({ workAt: '', days: [0] }, at(4, 7)), null); assert.equal(nextWork({ workAt: '09:00', days: [] }, at(4, 7)), null);
});
test('only timed events at a real place in the next day are used, soonest first and once each', () => {
  const now = at(4, 8), e = (title, h, place, more = {}) => ({ title, begin: at(4, h), place, ...more });
  const l = readEvents([e('Dentist', 15, '12 High St'), e('Gym', 10, ' The\nGym '), e('Gym', 10, 'The Gym'), e('Call', 11, 'https://zoom.us/j/1'), e('Sync', 11, 'Microsoft Teams Meeting'), e('Trip', 12, 'Paris', { allDay: true }), e('Gone', 7, 'Here'), e('No place', 12, ''), { title: 'Next week', begin: at(12, 9), place: 'Bath' }], now);
  assert.deepEqual(l.map(x => x.title), ['Gym', 'Dentist']); assert.equal(l[0].text, 'The Gym'); assert.deepEqual(readEvents(null), []);
});
test('leaving time gets you there early enough, to the minute', () => {
  assert.equal(leaveBy(() => 1800, at(4, 9)), at(4, 8, 30)); assert.equal(leaveBy(() => 1800, at(4, 9), 10), at(4, 8, 20)); assert.equal(leaveBy(() => 1801, at(4, 9)), at(4, 8, 29));
});
test('rush hour is counted for when you would set off', () => {
  const rush = d => (+d >= at(4, 8) && +d < at(4, 9) ? 3000 : 1200), got = leaveBy(rush, at(4, 9));
  assert.ok(got + rush(got) * 1000 <= at(4, 9)); assert.ok(got + MIN + rush(got + MIN) * 1000 > at(4, 9));
  const ramp = d => 1200 + Math.max(0, (+d - at(4, 7)) / 1000 * 0.4), g = leaveBy(ramp, at(4, 9)); assert.ok(g + ramp(g) * 1000 <= at(4, 9) && g + ramp(g) * 1000 > at(4, 9) - 3 * MIN);
});
const p = (name, address) => ({ name, address, coord: [0, 0] });
test('a place has to match what the event says', () => {
  assert.ok(matches('12 High Street, Exeter EX4 3LF, UK', p('12 High Street', '12 High Street, Exeter, EX4 3LF, United Kingdom')));
  assert.ok(matches('Costa Coffee, High St, Exeter', p('Costa Coffee', 'High Street, Exeter, Devon')));
  assert.ok(matches('Exeter Library', p('Exeter Library', 'Castle Street, Exeter')));
  assert.ok(!matches('12 High Street, Exeter EX4 3LF', p('12 High Street', 'Oxford, OX1 4AA')));
  assert.ok(!matches('Costa Coffee, Exeter, UK', p('Costa Coffee', 'Leeds, United Kingdom')));
  assert.ok(!matches('Room 3', p('Room 3 Cafe', 'Leeds')));
});
test('it looks again without the room name, then by postcode, then gives up', async () => {
  const asked = [], home = p('EX4 3LF', 'Exeter, EX4 3LF');
  assert.equal(await findPlace('Room 2, Acme House, Exeter EX4 3LF', async t => { asked.push(t); return t === 'EX4 3LF' ? [home] : [p('Room 2', 'Leeds, LS1 1AA')]; }), home);
  assert.deepEqual(asked, ['Room 2, Acme House, Exeter EX4 3LF', 'Acme House, Exeter EX4 3LF', 'EX4 3LF']);
  assert.equal(await findPlace("Dave's", async () => [p('Davenport', 'Stockport')]), null);
});
test('tomorrow starts from home, today from where you are', () => {
  const home = { coord: [1, 1] }, me = [2, 2], now = at(4, 20);
  assert.equal(startFor(at(5, 9), me, home, now).name, 'Home'); assert.equal(startFor(at(4, 22), me, home, now).name, 'here'); assert.equal(startFor(at(5, 9), me, null, now).name, 'here'); assert.equal(startFor(at(4, 22), null, home, now), null); // never guess they're at home today
});
