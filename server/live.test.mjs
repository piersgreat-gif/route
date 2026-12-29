// node --test server/live.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLive, FORGET } from './live.mjs';

const KEY = 'k'.repeat(64), HERE = [-3.53, 50.72];
const setup = () => {
  let t = 1.8e12; const l = createLive({ now: () => t });
  const post = (b, ip = '1.1.1.1', type = 'application/json') => l.answer({ method: 'POST', url: '/api/live', type, text: JSON.stringify(b), ip });
  const trip = x => ({ key: KEY, coord: HERE, heading: 90, arrive: t + 6e5, meters: 5000, dest: { name: 'Exeter Airport', coord: [-3.41, 50.73] }, mode: 'drive', ...x });
  return { l, post, trip, look: id => l.answer({ method: 'GET', url: '/api/live/' + id }), pass: ms => { t += ms; } };
};

test('someone with the link sees the trip, and nothing that lets them change it', () => {
  const { post, trip, look, pass } = setup(), a = post(trip()); assert.equal(a.status, 200); assert.equal(a.out.id.length, 22);
  pass(5000); const v = look(a.out.id); assert.equal(v.status, 200); assert.deepEqual(v.out.coord, HERE); assert.equal(v.out.age, 5000);
  assert.ok(!JSON.stringify(v.out).includes(KEY)); assert.ok(!JSON.stringify(a.out).includes(KEY));
  assert.equal(post(trip({ key: a.out.id })).status, 400, 'the link is not a key');
  assert.notEqual(post(trip({ key: a.out.id.repeat(2) })).out.id, a.out.id, 'nor does it lead back to one');
});
test('each update replaces the last, and the link stays the same after a restart', () => {
  const { post, trip, look, pass } = setup(), id = post(trip()).out.id; pass(15e3);
  assert.equal(post(trip({ coord: [-3.5, 50.72], via: 'Tesco', resting: true })).out.id, id);
  const v = look(id).out; assert.deepEqual(v.coord, [-3.5, 50.72]); assert.equal(v.via, 'Tesco'); assert.equal(v.resting, true);
  const b = setup(); assert.equal(b.look(id).status, 404); assert.equal(b.post(b.trip()).out.id, id);
});
test('ending deletes the position at once and a late update cannot bring it back', () => {
  for (const done of ['arrived', 'stopped']) {
    const { post, trip, look, pass } = setup(), id = post(trip()).out.id; pass(15e3); assert.equal(post({ key: KEY, done }).status, 200);
    const v = look(id).out; assert.equal(v.state, done); assert.ok(!('coord' in v)); assert.ok(!JSON.stringify(v).includes('50.7'));
    pass(15e3); assert.equal(post(trip()).status, 410); assert.ok(!('coord' in look(id).out)); assert.equal(post({ key: KEY, done }).status, 200);
  }
});
test('a phone that goes quiet is forgotten after half an hour, and nothing lasts beyond a day', () => {
  const { l, post, trip, look, pass } = setup(), id = post(trip()).out.id;
  pass(FORGET - 1); assert.equal(look(id).status, 200); pass(2); l.tidy(); assert.equal(l.size(), 0, 'without anyone asking'); assert.equal(look(id).status, 404);
  post(trip()); for (let i = 0; i < 24 * 6; i++) { pass(6e5); if (i < 24 * 6 - 1) post(trip()); } pass(1); assert.equal(look(id).status, 404);
});
test('nonsense and floods are refused', () => {
  const { post, trip, l } = setup();
  for (const x of [{ coord: ['1', 2] }, { coord: [0, 91] }, { coord: null }, { dest: null }, { dest: { name: 'x' } }, { arrive: 'soon' }, { arrive: 5 }, { meters: -1 }, { key: 'short' }, { key: {} }, { done: 'x' }]) assert.equal(post(trip(x)).status, 400, JSON.stringify(x));
  assert.equal(post(trip(), '', 'text/plain').status, 415); assert.equal(post(trip({ via: 'x'.repeat(2000) })).status, 413); assert.equal(post(null).status, 400);
  assert.equal(l.answer({ method: 'GET', url: '/api/live' }).status, 405); assert.equal(l.answer({ method: 'GET', url: '/api/live/short' }).status, 404);
  assert.equal(post(trip()).status, 200); assert.equal(post(trip()).status, 429, 'twice in a moment');
  let ok = 0; for (let i = 0; i < 40; i++) if (post(trip({ key: String(i).padStart(50, 'a') }), '2001:db8:1:9::' + i).status === 200) ok++;
  assert.equal(ok, 30, 'one home, however many addresses it has'); assert.equal(post(trip({ key: 'b'.repeat(50) }), '9.9.9.9').status, 200);
});
test('names are cut short and hidden characters removed', () => {
  const { post, trip, look } = setup(), v = look(post(trip({ dest: { name: '\u202eHome\n' + 'x'.repeat(200), coord: HERE } })).out.id).out;
  assert.equal(v.dest.name.length, 80); assert.ok(!/[\u202e\n]/.test(v.dest.name));
});
