// node --test server/
import test from 'node:test';
import assert from 'node:assert/strict';
import { openReports } from './node.mjs';

const who = (n, net = n) => ({ device: 'device-' + n, net: 'net-' + net }), at = [-0.1246, 51.5007];
const setup = () => { let t = 1e12; const r = openReports({ now: () => t }); return { r, pass: ms => { t += ms; }, list: () => r.near({ lat: 51.5, lon: -0.1 }) }; };
const code = n => e => e.status === n;

test('a report reaches others nearby, not people far away', () => {
  const { r, list } = setup(); r.add({ kind: 'police', coord: at }, who(1));
  assert.equal(list().length, 1); assert.equal(list()[0].drivers, 1);
  assert.equal(r.near({ lat: 53.5, lon: -2.2 }).length, 0);
  assert.ok(!JSON.stringify(list()).includes('device-'), 'never says who reported it');
});
test('a second driver backs up the same report instead of duplicating it', () => {
  const { r, list } = setup(); r.add({ kind: 'crash', coord: at, heading: 90 }, who(1)); r.add({ kind: 'crash', coord: [at[0] + 0.0005, at[1]], heading: 100 }, who(2));
  assert.equal(list().length, 1); assert.equal(list()[0].drivers, 2);
  r.add({ kind: 'crash', coord: at, heading: 270 }, who(3)); assert.equal(list().length, 2, 'other side of the road is separate');
});
test('many phones on one connection count as one voice', () => {
  const { r, list } = setup(); const { report } = r.add({ kind: 'hazard', coord: at }, who(1));
  for (const n of [2, 3, 4]) r.vote(report.id, { there: false }, who(n, 'home'));
  assert.equal(list().length, 1); r.vote(report.id, { there: false }, who(5)); assert.equal(list().length, 0);
});
test('one person cannot remove a report or vote twice', () => {
  const { r, list } = setup(); const { report } = r.add({ kind: 'hazard', coord: at }, who(1));
  r.vote(report.id, { there: false }, who(2)); r.vote(report.id, { there: false }, who(2));
  assert.equal(list().length, 1);
  r.vote(report.id, { there: true }, who(3)); r.vote(report.id, { there: true }, who(4)); r.vote(report.id, { there: false }, who(5));
  assert.equal(list().length, 1, 'three say yes, two say no');
});
test('a phone whose reports keep being removed needs backing up', () => {
  const { r, list, pass } = setup();
  for (let i = 0; i < 2; i++) { const { report } = r.add({ kind: 'police', coord: at }, who('liar')); r.vote(report.id, { there: false }, who(1)); r.vote(report.id, { there: false }, who(2)); pass(6e4); }
  r.add({ kind: 'police', coord: at }, who('liar')); assert.equal(list().length, 0);
  r.add({ kind: 'police', coord: at }, who(3)); assert.equal(list().length, 1);
});
test('spam and teleporting are refused', () => {
  const { r, pass } = setup();
  r.add({ kind: 'police', coord: at }, who(1));
  assert.throws(() => r.add({ kind: 'police', coord: [2.29, 48.86] }, who(1)), code(422));
  for (let i = 0; i < 4; i++) { pass(1e4); r.add({ kind: 'hazard', coord: at }, who(1)); }
  assert.throws(() => r.add({ kind: 'hazard', coord: at }, who(1)), code(429));
  pass(11 * 6e4); r.add({ kind: 'hazard', coord: at }, who(1));
});
test('reports expire, and confirming keeps them alive', () => {
  const { r, list, pass } = setup(); const { report } = r.add({ kind: 'police', coord: at }, who(1));
  pass(50 * 6e4); r.vote(report.id, { there: true }, who(2)); pass(50 * 6e4); assert.equal(list().length, 1);
  pass(11 * 6e4); assert.equal(list().length, 0);
  pass(2 * 36e5); r.tidy(); assert.throws(() => r.vote(report.id, { there: true }, who(3)), code(404));
});
test('you can take back your own report until others confirm it', () => {
  const { r, list } = setup(); const a = r.add({ kind: 'works', coord: at }, who(1)).report;
  r.vote(a.id, { there: false }, who(1)); assert.equal(list().length, 0);
  const b = r.add({ kind: 'works', coord: at }, who(1)).report; r.vote(b.id, { there: true }, who(2));
  assert.throws(() => r.vote(b.id, { there: false }, who(1)), code(409));
});
test('nonsense is refused', () => {
  const { r } = setup();
  for (const b of [{ kind: 'constructor', coord: at }, { kind: 'police' }, { kind: 'police', coord: ['1', 2] }, { kind: 'police', coord: [0, 91] }, { kind: 'police', coord: [NaN, 1] }]) assert.throws(() => r.add(b, who(1)), code(400));
  assert.throws(() => r.near({ lat: NaN, lon: 0 }), code(400));
});
test('requests are checked, and one IPv6 home is one connection', () => {
  const { r, list } = setup(), body = (n, x) => JSON.stringify({ device: 'device-number-000000-' + n, ...x });
  const send = (n, url, x, ip, type = 'application/json') => r.answer({ method: 'POST', url, type, text: body(n, x), ip });
  const a = send(1, '/api/reports', { kind: 'hazard', coord: at }, '2001:db8:1:2::1'); assert.equal(a.status, 200);
  const no = `/api/reports/${a.out.report.id}/vote`;
  send(2, no, { there: false }, '2001:db8:1:9::5'); send(3, no, { there: false }, '2001:db8:1:9:aaaa:bbbb:cccc:dddd'); assert.equal(list().length, 1, 'same home twice');
  send(4, no, { there: false }, '203.0.113.9'); assert.equal(list().length, 0);
  assert.equal(send(5, '/api/reports', { kind: 'hazard', coord: at }, '1.1.1.1', 'text/plain').status, 415);
  assert.equal(r.answer({ method: 'GET', url: '/api/reports?lat=51.5&lon=-0.1' }).status, 200);
  assert.equal(r.answer({ method: 'GET', url: '/api/other' }).status, 404);
  assert.equal(r.answer({ method: 'DELETE', url: '/api/reports' }).status, 405);
});
test('nothing is kept once it has served its purpose', () => {
  const { r, pass } = setup(); r.add({ kind: 'police', coord: at }, who(1)); assert.equal(r.tidy(), true);
  pass(61 * 864e5); assert.equal(r.tidy(), false);
});
