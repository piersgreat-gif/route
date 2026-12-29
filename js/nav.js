// Turn-by-turn engine. Takes real GPS fixes, knows nothing about the DOM.
import { distance, bearing, route as fetchRoute, settings, sayDist } from './services.js';

const apart = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
/** Closest point on the route between two shape indexes. `doubt` adds metres to places that are less likely than they look. */
export function project(r, p, lo = 0, hi = r.coords.length - 2, doubt) {
  const kx = Math.cos(p[1] * Math.PI / 180) * 111320, ky = 110540;
  let best = { off: Infinity, score: Infinity };
  for (let i = Math.max(0, lo); i <= Math.min(hi, r.coords.length - 2); i++) {
    const a = r.coords[i], b = r.coords[i + 1];
    const bx = (b[0] - a[0]) * kx, by = (b[1] - a[1]) * ky, px = (p[0] - a[0]) * kx, py = (p[1] - a[1]) * ky;
    const len = bx * bx + by * by, t = len ? Math.min(1, Math.max(0, (px * bx + py * by) / len)) : 0;
    const off = Math.hypot(px - bx * t, py - by * t);
    if (off >= best.score) continue;
    const along = r.cum[i] + (r.cum[i + 1] - r.cum[i]) * t, score = off + (doubt ? doubt(i, along) : 0);
    if (score < best.score) best = { off, score, i, along, point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] };
  }
  return best;
}

/** Which lanes to be in, in words. Empty when any lane will do or the lanes aren't mapped. */
export function laneHint(lanes) {
  const on = (lanes || []).flatMap((l, i) => (l.active ? [i] : [])), n = on.length, all = lanes?.length;
  if (!n || n === all || on[n - 1] - on[0] !== n - 1) return '';
  const side = on[0] === 0 ? 'left' : on[n - 1] === all - 1 ? 'right' : on[0] === all - 1 - on[n - 1] ? 'middle' : '';
  return side && `Use the ${side} ${n === 1 ? 'lane' : n + ' lanes'}.`;
}

const native = window.RouteNative; // only there inside the Android app, where web speech doesn't exist
export const hush = () => (native ? native.hush() : window.speechSynthesis?.cancel());

/** Seconds since the phone was actually at this fix. GPS always answers late. */
const ageOf = fix => Math.min(3, Math.max(0, fix.at == null ? 0 : (Date.now() - fix.at) / 1000));
export const GLIDE = 0.95; // seconds the arrow takes to reach each new spot, so it aims for where the car will be by then

export class Navigator {
  constructor(route, dest, on) {
    this.dest = dest; this.on = on; this.done = false; this.rerouting = false;
    this.offCount = 0; this.lastReroute = 0; this.via = null; this.rest = null;
    this.setRoute(route);
  }
  setRoute(r, moving) {
    this.route = r; this.pos = null; this.spoken = new Set(); this.started = null;
    this.offCount = 0; this.doubt = 0; this.offs = []; this.runs = []; this.unmapped = false; this.joined = !!moving; this.startOff = null; this.furthest = 0; this.back = 0; this.seenAt = Date.now();
    // While a stop is ahead only match the road up to it, and afterwards only the road beyond, since both often share a street.
    this.lo = 0; this.hi = this.via ? Math.max(0, r.stops[0] - 1) : r.coords.length - 2;
  }
  say(text, urgent) {
    if (!settings.voice || !text) return;
    if (native) return native.say(text, !!urgent);
    if (!('speechSynthesis' in window)) return;
    if (urgent) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text); u.lang = navigator.language === 'en-GB' ? 'en-GB' : 'en-US';
    speechSynthesis.speak(u);
  }
  begin() { this.say(this.route.steps[0]?.verbal_pre_transition_instruction); }
  stop() { this.done = true; hush(); }

  /** Finds this fix on the route. Routes often pass the same spot twice, so it prefers where the car should be by now, facing the right way. */
  match(fix, lo, hi) {
    const r = this.route, sp = fix.speed || 0, due = (this.pos?.along ?? r.cum[this.lo]) + sp * (Date.now() - this.seenAt) / 1000;
    return project(r, fix.coord, lo, hi, (i, along) => Math.min(40, 0.04 * Math.max(0, Math.abs(along - due) - 80)) + (sp > 3 && fix.heading != null && apart(fix.heading, bearing(r.coords[i], r.coords[i + 1])) > 100 ? 30 : 0));
  }
  /** How far the car goes in the next few seconds, allowing for braking or speeding up. */
  reach(fix, secs) {
    const v = fix.speed || 0, a = this.pull || 0, t = a < 0 ? Math.min(secs, v / -a) : secs;
    return Math.max(0, v * t + a * t * t / 2);
  }
  /** The spot this many metres further along the route. It waits at a real corner until GPS shows the car took it. */
  further(hit, meters) {
    const { coords, cum } = this.route; let i = hit.i; const goal = hit.along + meters;
    while (i < this.hi && cum[i + 1] <= goal) {
      if (cum[i + 1] - hit.along > 1 && cum[i + 2] - cum[i + 1] > 1 && apart(bearing(coords[i], coords[i + 1]), bearing(coords[i + 1], coords[i + 2])) > 35) break;
      i++;
    }
    const along = Math.min(goal, cum[i + 1]), k = cum[i + 1] > cum[i] ? (along - cum[i]) / (cum[i + 1] - cum[i]) : 0, a = coords[i], b = coords[i + 1];
    return { i, along, point: [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k] };
  }
  /** Where a car that's left the route will be, going by its own direction. */
  onward(fix, secs) {
    if (fix.heading == null || !(fix.speed > 1)) return fix.coord;
    const m = this.reach(fix, secs), h = fix.heading * Math.PI / 180;
    return [fix.coord[0] + m * Math.sin(h) / (111320 * Math.cos(fix.coord[1] * Math.PI / 180)), fix.coord[1] + m * Math.cos(h) / 110540];
  }
  /** How differently the car is pointing from every bit of road it could be on just here. */
  turnedAway(fix, hit) {
    const { coords, cum } = this.route, span = Math.max(30, (fix.speed || 0) * 2) + Math.min(fix.accuracy || 20, 60); let best = 180;
    for (let i = hit.i; i >= 0 && hit.along - cum[i + 1] < span; i--) best = Math.min(best, apart(fix.heading, bearing(coords[i], coords[i + 1])));
    for (let i = hit.i + 1; i < coords.length - 1 && cum[i] - hit.along < span; i++) best = Math.min(best, apart(fix.heading, bearing(coords[i], coords[i + 1])));
    return best;
  }
  /** Adds up the signs that a car has left the route: too far from it, pointing another way, or steadily drifting off. At 3 it has. */
  judge(fix, hit) {
    const v = fix.speed || 0, acc = Math.min(fix.accuracy || 20, 60), near = Math.max(12, acc * 1.2), far = Math.max(24, acc * 1.6 + 12);
    this.offs = [...this.offs.slice(-3), hit.off]; this.runs = [...this.runs.slice(-2), { along: hit.along, v }]; const o = this.offs, n = o.length, runs = this.runs;
    const angle = v > 3.5 && fix.heading != null ? this.turnedAway(fix, hit) : null, away = angle > 45;
    // Driving on, straight away from the route and no further along it, means a turn was missed.
    const stuck = runs.length > 2 && v > 3 && o[n - 1] - o[n - 3] > (runs[1].v + runs[2].v) * 0.6 && runs[2].along - runs[0].along < (runs[1].v + runs[2].v) * 0.35;
    const steady = angle != null && angle < 25 && !stuck, drifting = n > 3 && o[n - 1] - o[n - 2] > 1.5 && o[n - 2] - o[n - 3] > 1.5 && o[n - 1] - o[n - 4] > Math.max(6, acc * 1.1);
    // Pointing along the road and still making progress looks more like poor GPS than a wrong turn.
    const signs = (hit.off > far * 2 ? 2 : hit.off > (steady ? far * 1.4 : far) ? (steady ? 0.5 : 1) : 0) + (stuck && hit.off > near ? (acc > 12 ? 0.75 : 1.5) : 0) + (away ? (hit.off > near * 0.6 ? 2 : 1) : 0) + (drifting && hit.off > near ? 1 : 0);
    this.doubt = signs ? Math.min(6, this.doubt + signs) : hit.off < near ? 0 : Math.max(0, this.doubt - 1);
    return { near, back: angle > 120, lost: this.doubt >= 3, unsure: this.doubt > 0 && hit.off > near * 0.6 };
  }
  /** True once a car has clearly been going back along the route, not just wobbling on the spot. */
  wrongWay(fix, hit) {
    if (this.route.mode !== 'drive' || (fix.speed ?? 0) < 3) return this.back >= 4;
    this.furthest = Math.max(this.furthest, hit.along);
    const facing = fix.heading == null ? null : apart(fix.heading, bearing(this.route.coords[hit.i], this.route.coords[hit.i + 1])) > 120;
    this.back = facing === false ? 0 : this.furthest - hit.along > (facing ? 40 : 120) ? this.back + 1 : Math.min(this.back, 3);
    if (facing === false) this.furthest = hit.along;
    return this.back >= 4;
  }
  /** fix: { coord, accuracy, speed (m/s|null), heading (deg|null), at (when it was measured, ms) } */
  update(fix) {
    if (this.done) return;
    const was = this.fix, gap = was && fix.at && was.at ? (fix.at - was.at) / 1000 : 0; this.fix = fix;
    if (gap > 0.3 && gap < 4 && fix.speed != null && was.speed != null) this.pull = Math.max(-4, Math.min(2.5, (fix.speed - was.speed) / gap)); else if (gap) this.pull = 0;
    if (this.rest && !this.leaving(fix)) return;
    const r = this.route, car = r.mode === 'drive', age = ageOf(fix), tol = Math.max(r.mode === 'drive' ? 40 : 30, Math.min(fix.accuracy, 80) * 1.2);
    let hit;
    if (this.pos) {
      let hi = this.pos.i; const reach = r.cum[hi] + 1500;
      while (hi < r.coords.length - 2 && r.cum[hi] < reach) hi++;
      let lo = this.pos.i; const behind = r.cum[lo] - 200; while (lo > this.lo && r.cum[lo] > behind) lo--;
      hit = this.match(fix, lo, Math.min(this.hi, hi));
    }
    if (!hit || (hit.off > (car && this.joined ? Math.max(24, tol / 2) : tol) && (this.offCount || this.doubt || Date.now() - this.seenAt > 5000))) hit = this.match(fix, this.lo, this.hi); // one stray fix isn't enough to look elsewhere
    const parkedUp = this.via && distance(fix.coord, this.via.coord) < 80 && (fix.speed ?? 0) < 1.5;
    if (this.via && (parkedUp || (hit.off <= tol && r.cum[r.stops[0]] - hit.along < 35))) return this.reachStop(fix);

    if (hit.off > tol && !this.joined) {
      // Parked away from the road: guide to the start instead of rerouting, unless they head off elsewhere.
      this.startOff ??= hit.off;
      if (hit.off < this.startOff + (car && fix.speed > 5 && !this.unmapped ? 30 : 80)) {
        this.on.update({ approach: hit.off, street: r.steps[0].street_names?.[0], coord: fix.coord, heading: fix.heading ?? bearing(fix.coord, hit.point), toNext: 0 });
        return;
      }
    }
    const sure = car && this.joined ? this.judge(fix, hit) : null;
    if (sure?.lost) {
      this.reroute(fix); if (this.done) return;
      this.on.update({ off: true, back: sure.back, coord: this.onward(fix, age + GLIDE), heading: fix.heading, rerouting: this.rerouting || !this.failed });
      return;
    }
    if (hit.off > tol && !sure) {
      if (fix.accuracy < 100) this.offCount += hit.off > tol * 1.6 ? 2 : 1; // well away counts double, since poor GPS often drifts just past the limit
      if (this.offCount >= 6) this.reroute(fix);
      this.on.update({ off: true, coord: this.onward(fix, age + GLIDE), heading: fix.heading, rerouting: this.rerouting });
      return;
    }
    this.offCount = 0; this.joined = true; this.unmapped = false; this.pos = hit; this.seenAt = Date.now();
    if (this.wrongWay(fix, hit)) {
      this.reroute(fix); this.on.update({ off: true, back: true, coord: fix.coord, heading: fix.heading, rerouting: this.rerouting });
      return;
    }
    this.started ??= { at: Date.now(), along: hit.along };

    // GPS says where the car was; everything shown and said is for where it is.
    const now = this.further(hit, sure?.unsure ? 0 : this.reach(fix, age)), soon = this.further(hit, this.reach(fix, age + GLIDE)), look = this.further(soon, 10);
    const n = r.steps.findIndex(s => s.begin > now.i);
    const last = r.steps.length - 1, nextIdx = n < 0 ? last : n;
    const next = r.steps[nextIdx], cur = r.steps[Math.max(0, nextIdx - 1)];
    const total = r.cum[r.cum.length - 1], toNext = Math.max(0, r.cum[next.begin] - now.along), remaining = Math.max(0, total - now.along);
    const curLen = r.cum[cur.end] - r.cum[cur.begin];
    const seconds = (r.forecast?.factor || 1) * ((curLen > 0 ? cur.time * Math.min(1, toNext / curLen) : 0) + r.steps.slice(nextIdx).reduce((s, x) => s + x.time, 0));

    if (remaining < (r.mode === 'drive' ? 30 : 15) || (remaining < 70 && (fix.speed ?? 99) < 0.5)) {
      this.say('You have arrived.');
      this.done = true;
      this.on.arrive(this.dest, { seconds: (Date.now() - this.started.at) / 1000, share: (total - this.started.along) / total, route: r });
      return;
    }
    this.announce(next, nextIdx, toNext, fix.speed || 0);

    const limit = r.edges?.find(e => now.i >= e.from && now.i < e.to)?.limit || null, off = sure?.unsure;
    this.on.update({
      // Not sure they're still on the route? Then the arrow shows the car's own position, never one tidied onto the line.
      off: false, unsure: !!off, coord: off ? this.onward(fix, age + GLIDE) : soon.point, line: { point: off ? hit.point : soon.point, index: off ? hit.i : soon.i }, along: now.along, index: now.i, next, then: r.steps[nextIdx + 1], toNext, remaining, seconds, limit,
      heading: off && fix.heading != null ? fix.heading : look.along - soon.along > 2 ? bearing(soon.point, look.point) : bearing(r.coords[soon.i], r.coords[soon.i + 1]), fix,
    });
  }

  reachStop(fix) {
    const r = this.route, s = this.via; this.via = null; this.pos = null; this.offCount = 0; this.joined = true;
    this.lo = r.stops[0]; this.hi = r.coords.length - 2; this.rest = { name: s.name, coord: fix.coord, slowed: false };
    this.say(`You've reached ${s.name}.`); this.on.stop(s); this.leaving(fix);
  }
  /** At a stop: stay quiet, and don't reroute around a car park, until they set off again. */
  leaving(fix) {
    const { rest, route: r } = this, sp = fix.speed ?? 0; rest.slowed ||= sp < 1.5;
    if (distance(rest.coord, fix.coord) > (r.mode === 'drive' ? 150 : 40) || (rest.slowed && sp > 4)) {
      this.rest = null; this.say(r.steps.find(s => s.begin >= this.lo && s.stop == null)?.verbal_pre_transition_instruction); return true;
    }
    this.on.update({ rest: rest.name, coord: fix.coord, heading: fix.heading, toNext: 0, seconds: r.steps.filter(s => s.begin >= this.lo).reduce((t, s) => t + s.time, 0), remaining: r.cum[r.cum.length - 1] - r.cum[this.lo] });
    return false;
  }
  /** Adds, swaps or (with null) removes the stop. Throws and keeps the current route if that fails. */
  async setStop(place) {
    if (this.rerouting || !this.fix) throw new Error('Busy');
    this.rerouting = true;
    try {
      const r = await this.fetch(this.fix, place);
      if (this.done) return;
      this.via = place; this.rest = null; this.setRoute(r); this.lastReroute = Date.now(); this.on.reroute(r); this.begin();
    } finally { this.rerouting = false; }
  }
  async fetch(fix, via) {
    const moving = this.route.mode === 'drive' && fix.speed > 2 && fix.heading != null;
    return (await fetchRoute(moving ? this.onward(fix, ageOf(fix)) : fix.coord, this.dest.coord, this.route.mode, { ...settings, single: true, quick: true, via, heading: moving ? fix.heading : null }))[0];
  }

  announce(step, idx, d, speed) {
    const drive = this.route.mode === 'drive';
    const now = Math.max(drive ? 45 : 20, speed * 6);
    const marks = [[now, 'now'], [Math.max(drive ? 350 : 60, speed * 18), 'soon'], ...(speed > 18 ? [[1600, 'far']] : [])];
    const mark = marks.find(([m]) => d <= m);
    if (!mark) return;
    const [, tag] = mark, order = ['far', 'soon', 'now'];
    if (this.spoken.has(idx + tag)) return;
    order.slice(0, order.indexOf(tag) + 1).forEach(t => this.spoken.add(idx + t));
    if (tag === 'now') return this.say(step.verbal_pre_transition_instruction || step.instruction, true);
    const line = step.verbal_transition_alert_instruction || step.instruction;
    this.say(`In ${sayDist(d)}, ${line.charAt(0).toLowerCase()}${line.slice(1)} ${laneHint(step.lanes)}`.trim());
  }

  /** Whether a new route sets off along the road we're already meant to be on, which means the car never left it. */
  sameAhead(r) {
    const old = this.route, end = Math.min(400, r.cum[r.cum.length - 1]); let last = -Infinity, i = 0;
    for (const d of [0, 25, 50, 80, 120, 180, 250, 320, 400]) {
      if (d > end) break; while (i < r.coords.length - 2 && r.cum[i + 1] < d) i++;
      const k = (d - r.cum[i]) / Math.max(0.1, r.cum[i + 1] - r.cum[i]), a = r.coords[i], b = r.coords[i + 1], hit = project(old, [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k], this.lo, this.hi);
      if (hit.off > 12 || hit.along < last - 5) return false; last = hit.along;
    }
    return true;
  }
  async reroute(fix) {
    const drive = this.route.mode === 'drive'; if (this.rerouting || Date.now() - this.lastReroute < (this.failed ? 2500 : drive ? 4000 : 10000)) return;
    this.rerouting = true; this.lastReroute = Date.now();
    try {
      const r = await this.fetch(fix, this.via);
      if (this.done) return; this.failed = false;
      if (drive && this.joined && this.pos && !this.doubt && !this.back) return; // back on the route by the time the answer came, so there's nothing to change
      const same = drive && this.joined && this.sameAhead(r);
      if (same) { // the router puts them on the road they were already meant to be on
        const at = this.match(this.fix, this.lo, this.hi), turned = this.fix.speed > 3.5 && this.fix.heading != null && this.turnedAway(this.fix, at) > 45;
        this.doubt = 0; this.offs = []; this.runs = [];
        if (turned || at.off > 45) { this.joined = false; this.startOff = null; this.unmapped = true; } // really somewhere the map has no road, such as a car park: quietly point back to the route
        return;
      }
      this.setRoute(r, drive && this.fix.speed > 2); this.rerouting = false; this.on.reroute(r); this.begin(); this.update(this.fix); // show it straight away, not at the next fix
    } catch { this.failed = true; this.on.rerouteFailed(); } finally { this.rerouting = false; }
  }
}
