// Every piece of data the app shows comes through here, from a live source or this device's storage.
// If a source has no answer the functions return null/[] or throw. Nothing is ever filled in.

import * as offline from './offline.js';

const PHOTON = 'https://photon.komoot.io';
const VALHALLA = 'https://valhalla1.openstreetmap.de';
const OVERPASS = 'https://overpass-api.de/api/interpreter';

async function getJSON(url, opts = {}) {
  const timeout = AbortSignal.timeout(opts.timeout || 25000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const res = await fetch(url, { ...opts, signal });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(body?.error || `HTTP ${res.status}`), { status: res.status, code: body?.error_code });
  return body;
}

/** Asks the live service, and turns to the saved map when there's no answer. A live service that says no is still an answer. */
async function orSaved(live, kept, signal) {
  if (navigator.onLine === false) return kept();
  try { return await live(); } catch (e) {
    if (signal?.aborted || (e.status >= 400 && e.status < 429)) throw e;
    const r = await kept().catch(() => null); if (!r) throw e; return r;
  }
}

/* ---------- geometry ---------- */
const R = 6371008.8, rad = Math.PI / 180;
export function distance(a, b) {
  const dLat = (b[1] - a[1]) * rad, dLon = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
export function bearing(a, b) {
  const dLon = (b[0] - a[0]) * rad, y = Math.sin(dLon) * Math.cos(b[1] * rad);
  const x = Math.cos(a[1] * rad) * Math.sin(b[1] * rad) - Math.sin(a[1] * rad) * Math.cos(b[1] * rad) * Math.cos(dLon);
  return (Math.atan2(y, x) / rad + 360) % 360;
}
function decode(str) { // Valhalla polyline, 6 decimal places
  const out = []; let i = 0, lat = 0, lon = 0;
  const next = () => { let b, s = 0, r = 0; do { b = str.charCodeAt(i++) - 63; r |= (b & 31) << s; s += 5; } while (b >= 32); return r & 1 ? ~(r >> 1) : r >> 1; };
  while (i < str.length) { lat += next(); lon += next(); out.push([lon / 1e6, lat / 1e6]); }
  return out;
}

/* ---------- places ---------- */
export const pretty = s => { const t = String(s || '').replace(/[_;]/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };

const address = p => {
  const street = [p.housenumber, p.street].filter(Boolean).join(' ');
  return [...new Set([street, p.locality || p.district, p.city, p.state, p.postcode, p.country].filter(Boolean))].join(', ');
};
function fromPhoton(f) {
  const p = f.properties;
  const street = [p.housenumber, p.street].filter(Boolean).join(' ');
  return {
    name: p.name || street || p.city || p.country || 'Unnamed place', address: address(p),
    country: p.countrycode, kind: p.osm_key === 'place' || p.osm_value === 'yes' ? pretty(p.type) : pretty(p.osm_value),
    coord: f.geometry.coordinates, area: /^(city|district|county|state|country)$/.test(p.type), osm: { N: 'node', W: 'way', R: 'relation' }[p.osm_type] + '/' + p.osm_id,
  };
}
const norm = s => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’.]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const NEAR = 40000;
/** Closest matches first. A well-known place further away, such as a city, still leads unless the name is common nearby. */
export function rank(list, q, at) {
  const want = norm(q), words = want.split(' '), has = s => { const t = norm(s).split(' '); return words.every(w => t.some(x => x.startsWith(w))); };
  const all = list.map(p => ({ p, d: at ? distance(at, p.coord) : 0, fit: p.by || has(p.name) ? 0 : has(p.name + ' ' + p.address) ? 1 : 2 }));
  if (!at) return all.map(x => x.p);
  const good = all.some(x => x.fit < 2), kept = all.filter(x => !good || x.fit < 2 || x.d < NEAR);
  const close = kept.filter(x => x.d <= NEAR).sort((a, b) => a.fit - b.fit || a.d - b.d), far = kept.filter(x => x.d > NEAR);
  const same = close.filter(x => x.p.by || norm(x.p.name) === want).length;
  if (all[0] === far[0] && far[0]?.fit === 0 && same < 2) close.splice(same, 0, far.shift());
  return [...close, ...far].map(x => x.p);
}
/** Shops and services near a point by name, brand or who runs them, including initials: OSJCT finds Orders of St John Care Trust. */
async function named(q, near, signal) {
  const words = norm(q).split(' '), start = '(^|[^a-z])';
  let re = start + words.map(w => [...w].join("['’.]?")).join('[^a-z0-9]+');
  if (words.length === 1 && /^[a-z]{3,6}$/.test(words[0])) re += '|' + start + [...words[0]].join("[a-z.'’]*( (of|the|and|for|&))* ") + "[a-z.'’]*";
  const data = await getJSON(OVERPASS + '?data=' + encodeURIComponent(`[out:json][timeout:8];nwr(around:25000,${near.lat.toFixed(3)},${near.lng.toFixed(3)})[~"^(name|brand|operator|alt_name|short_name)$"~"${re}",i][~"^(${KIND_KEYS.join('|')}|healthcare|craft)$"~"."];out center tags 60;`), { signal, timeout: 9000 });
  if (data.remark && !data.elements.length) throw new Error(data.remark);
  return data.elements.map(e => ({ ...fromOSM(e, null), by: e.tags.brand || e.tags.operator || e.tags.name })).filter(p => p.name && p.coord[0] != null);
}
const pause = (ms, signal) => new Promise((ok, no) => { const t = setTimeout(ok, ms); signal?.addEventListener('abort', () => { clearTimeout(t); no(signal.reason); }, { once: true }); });
const recent = new Map(), KEEP = 10 * 60e3; // full answers, so going back or retyping is instant
/** Looks up places. When a slower look nearby is worthwhile, first() gets the quick results straight away. */
export async function search(q, near, signal, now, first) {
  if (!offline.saved().length) return liveSearch(q, near, signal, now, first);
  return orSaved(() => liveSearch(q, near, signal, now, first, 7000), async () => { const list = await offline.search(q, near && [near.lng, near.lat]); return list && { list, partial: false, offline: true }; }, signal);
}
async function liveSearch(q, near, signal, now, first, timeout) {
  const key = norm(q) + (near ? `|${near.lat.toFixed(2)}|${near.lng.toFixed(2)}|${Math.round(near.zoom)}` : ''), had = recent.get(key);
  if (had && Date.now() - had.at < KEEP) return { list: had.list, partial: false };
  const u = new URL(PHOTON + '/api/');
  u.searchParams.set('q', q); u.searchParams.set('limit', 30); u.searchParams.set('lang', 'en');
  if (near) { u.searchParams.set('lat', near.lat.toFixed(3)); u.searchParams.set('lon', near.lng.toFixed(3)); u.searchParams.set('zoom', Math.round(Math.min(16, Math.max(4, near.zoom)))); }
  const at = near && [near.lng, near.lat], want = norm(q);
  let list = (await getJSON(u, { signal, timeout })).features.map(fromPhoton), partial = false;
  const tidy = l => { const seen = new Set(); return rank(l, q, at).filter(p => { const k = p.name + p.address; return !seen.has(k) && seen.add(k); }).slice(0, 15); };
  // The address search doesn't know who runs a place, so look closer when it found little nearby.
  const close = rank(list, q, at).filter(p => at && distance(at, p.coord) < 16000 && norm(p.name).includes(want)).length;
  if (at && near.zoom >= 10 && close < 3 && want.length > 2 && !/\d/.test(want) && !(list[0]?.area && norm(list[0].name) === want)) {
    // A match miles away may be about to be beaten by one round the corner, so give that a moment before showing it.
    const quick = tidy(list), close = quick.filter(p => distance(at, p.coord) < NEAR || norm(p.name) === want);
    first?.(close);
    const later = first && !close.length && quick.length ? setTimeout(() => { if (!signal?.aborted) first(quick); }, 2500) : 0;
    try {
      if (!now) await pause(450, signal); // someone still typing shouldn't set off a big search for every letter
      const more = await named(q, near, signal), ids = new Set(more.map(p => p.osm)); list = [...list.filter(p => !ids.has(p.osm)), ...more];
    } catch (e) { if (signal?.aborted) throw e; partial = true; } finally { clearTimeout(later); }
  }
  list = tidy(list);
  if (!partial) { recent.delete(key); recent.set(key, { list, at: Date.now() }); if (recent.size > 60) recent.delete(recent.keys().next().value); }
  return { list, partial };
}
export async function reverse([lon, lat]) {
  const f = (await getJSON(`${PHOTON}/reverse?lat=${lat}&lon=${lon}&limit=1&lang=en`)).features[0];
  return f ? fromPhoton(f) : null;
}

/** The town or district a point is in. */
export async function townAt([lon, lat]) { const p = (await getJSON(`${PHOTON}/reverse?lat=${lat}&lon=${lon}&limit=1&lang=en`, { timeout: 8000 })).features[0]?.properties; return p?.city || p?.district || p?.county || p?.state || p?.name || null; }

export const CATEGORIES = [
  { id: 'fuel', label: 'Petrol', icon: 'fuel', color: '#3b7de0', q: '[amenity=fuel]' },
  { id: 'food', label: 'Food', icon: 'utensils', color: '#f08a24', q: '[amenity~"^(restaurant|fast_food)$"]' },
  { id: 'coffee', label: 'Coffee', icon: 'coffee', color: '#b9793b', q: '[amenity=cafe]' },
  { id: 'grocery', label: 'Groceries', icon: 'shopping-cart', color: '#e0a100', q: '[shop~"^(supermarket|convenience)$"]' },
  { id: 'parking', label: 'Parking', icon: 'circle-parking', color: '#3b7de0', q: '[amenity=parking][access!~"^(private|no)$"]' },
  { id: 'transit', label: 'Buses and trains', icon: 'bus', color: '#2f7fd6', q: '[~"^(highway|railway|amenity)$"~"^(bus_stop|bus_station|station|halt|tram_stop|ferry_terminal)$"][name]' },
  { id: 'ev', label: 'EV charging', icon: 'zap', color: '#3fa34d', q: '[amenity=charging_station]' },
  { id: 'hotel', label: 'Hotels', icon: 'bed', color: '#7d63d9', q: '[tourism~"^(hotel|motel|guest_house|hostel)$"]' },
  { id: 'atm', label: 'Cash', icon: 'banknote', color: '#74808d', q: '[~"^(amenity|atm)$"~"^(atm|yes)$"]' },
  { id: 'pharmacy', label: 'Pharmacy', icon: 'pill', color: '#e5484d', q: '[amenity=pharmacy]' },
  { id: 'hospital', label: 'Hospital', icon: 'hospital', color: '#e5484d', q: '[amenity=hospital]' },
];
const overpass = (q, signal, timeout = 30000) => getJSON(OVERPASS + '?data=' + encodeURIComponent(q), { signal, timeout });

/** For questions too long to fit in an address, such as the shape of a whole drive. */
export const openMap = (q, signal) => getJSON(OVERPASS, { method: 'POST', body: new URLSearchParams({ data: q }), signal, timeout: 30000 });

const KIND_KEYS = ['amenity', 'shop', 'tourism', 'leisure', 'historic', 'railway', 'office', 'aeroway', 'man_made', 'building'];
const kindOf = t => { if (t.highway === 'bus_stop') return 'Bus stop'; const k = KIND_KEYS.find(x => t[x] && t[x] !== 'yes'); return k ? pretty(t[k]) : ''; };
function fromOSM(e, fallback) {
  const t = e.tags || {};
  const a = [[t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' '), t['addr:city'], t['addr:postcode']].filter(Boolean).join(', ');
  const c = e.center || e;
  return { name: t['name:en'] || t.name || t.brand || t.operator || fallback, address: a, kind: kindOf(t), coord: [c.lon, c.lat], osm: `${e.type}/${e.id}`, tags: t };
}
export async function nearby(cat, center, signal) {
  const at = [center.lng, center.lat]; if (cat === 'transit' || !offline.covers(at)) return liveNearby(cat, center, signal);
  return orSaved(() => liveNearby(cat, center, signal, 12000), async () => {
    const c = CATEGORIES.find(x => x.id === cat), list = await offline.nearby(cat, at);
    return list && Object.assign(list.map(p => ({ ...p, name: p.name || c.label + ' (unnamed)' })), { offline: true });
  }, signal);
}
async function liveNearby(cat, center, signal, timeout) {
  const c = CATEGORIES.find(x => x.id === cat), at = [center.lng, center.lat];
  const radii = [700, 2500, 12000]; // widen until there's a useful number, so the closest ones are always included
  for (const radius of radii) {
    const data = await overpass(`[out:json][timeout:25];nwr(around:${radius},${center.lat.toFixed(5)},${center.lng.toFixed(5)})${c.q};out center tags;`, signal, timeout);
    if (data.remark && !data.elements.length) throw new Error(data.remark);
    if (data.elements.length >= 15 || radius === 12000) return data.elements.map(e => fromOSM(e, c.label + ' (unnamed)')).filter(p => p.coord[0] != null).sort((a, b) => distance(at, a.coord) - distance(at, b.coord)).slice(0, 40);
  }
}
export async function details(osm) {
  const [type, id] = osm.split('/');
  if (!/^(node|way|relation)$/.test(type) || !/^\d+$/.test(id)) return null;
  const e = (await overpass(`[out:json][timeout:15];${type}(${id});out center tags;`)).elements[0];
  return e ? fromOSM(e, null) : null;
}
/** A map label only gives a name and a point, so find the OSM object it was drawn from. */
export async function identify(name, [lon, lat]) {
  const n = name.replace(/["\\]/g, '\\$&');
  const els = (await overpass(`[out:json][timeout:15];nwr(around:120,${lat},${lon})[~"^name(:en)?$"~"."](if:t["name"]=="${n}"||t["name:en"]=="${n}");out center tags 5;`)).elements;
  return els[0] ? fromOSM(els[0], name) : null;
}
export async function wiki(tags) {
  let m = /^([a-z-]+):(.+)$/.exec(tags.wikipedia || '');
  if (m?.[1] !== 'en' && /^Q\d+$/.test(tags.wikidata || '')) { // prefer the English article when there is one
    const d = await getJSON(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${tags.wikidata}&props=sitelinks&sitefilter=enwiki&format=json&origin=*`).catch(() => null);
    const title = d?.entities?.[tags.wikidata]?.sitelinks?.enwiki?.title;
    if (title) m = [null, 'en', title];
  }
  if (!m) return null;
  const s = await getJSON(`https://${m[1]}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(m[2].replace(/ /g, '_'))}`);
  return s.type === 'standard' ? { text: s.extract, lang: m[1], image: s.thumbnail?.source, url: s.content_urls.desktop.page } : null;
}

/* ---------- open photos and reviews, shown inside the app ---------- */
const plain = html => new DOMParser().parseFromString(html || '', 'text/html').body.textContent.trim();
/** Street-level photos from Panoramax, closest first. */
export async function streetPhotos([lon, lat]) {
  const dy = 80 / 111000, dx = dy / Math.cos(lat * Math.PI / 180);
  const r = await getJSON(`https://api.panoramax.xyz/api/search?limit=60&bbox=${[lon - dx, lat - dy, lon + dx, lat + dy].map(v => v.toFixed(6)).join(',')}`);
  return (r.features || []).filter(f => f.assets?.sd && f.assets?.thumb).map(f => ({
    thumb: f.assets.thumb.href, full: f.assets.sd.href, meters: distance([lon, lat], f.geometry.coordinates), date: f.properties.datetime,
    by: f.providers?.find(p => p.roles?.includes('producer'))?.name?.replace(/@.*/, '') || 'a Panoramax contributor', licence: f.properties.license || 'open licence', from: 'Panoramax', pano: f.properties['pers:interior_orientation']?.field_of_view === 360,
  })).sort((a, b) => a.meters - b.meters).slice(0, 12);
}
/** Photos people took near a spot, from Wikimedia Commons. */
export async function nearbyPhotos([lon, lat]) {
  const u = new URL('https://commons.wikimedia.org/w/api.php');
  Object.entries({ action: 'query', generator: 'geosearch', ggsnamespace: 6, ggscoord: `${lat}|${lon}`, ggsradius: 120, ggslimit: 20, prop: 'imageinfo', iiprop: 'url|mime|extmetadata', iiurlwidth: 960, iiextmetadatafilter: 'Artist|LicenseShortName|DateTimeOriginal', format: 'json', origin: '*' }).forEach(([k, v]) => u.searchParams.set(k, v));
  const ask = async () => { const x = await getJSON(u); if (x.error) throw new Error(x.error.code); return x; };
  const r = await ask().catch(() => new Promise(ok => setTimeout(ok, 1800)).then(ask)); // Commons is sometimes briefly too busy
  return Object.values(r.query?.pages || {}).sort((a, b) => a.index - b.index).filter(p => p.imageinfo?.[0]?.mime === 'image/jpeg' && !/\b(map|plan|chart|diagram|1[5-8]\d\d)\b/i.test(p.title)).map(p => {
    const i = p.imageinfo[0], m = i.extmetadata || {};
    return { thumb: i.thumburl, full: i.thumburl, title: p.title.replace(/^File:|\.jpe?g$/gi, ''), date: m.DateTimeOriginal && plain(m.DateTimeOriginal.value).slice(0, 10), by: plain(m.Artist?.value) || 'unknown author', licence: m.LicenseShortName?.value || 'see source', from: 'Wikimedia Commons', page: i.descriptionurl };
  }).slice(0, 12);
}
/** Reviews from Mangrove, an open review database. Often empty, which is what the app then says. */
export async function reviews(p) {
  const r = await getJSON('https://api.mangrove.reviews/reviews?sub=' + encodeURIComponent(`geo:${p.coord[1]},${p.coord[0]}?q=${p.name}&u=50`));
  return (r.reviews || []).map(x => x.payload).filter(x => x.rating != null).sort((a, b) => b.iat - a.iat)
    .map(x => ({ stars: x.rating / 20, text: x.opinion || '', by: x.metadata?.nickname || 'Anonymous', at: new Date(x.iat * 1000) }));
}

/* ---------- routing ---------- */
const COSTING = { drive: 'auto', walk: 'pedestrian', bike: 'bicycle' };
/** The router calls every stop "your destination", so say which place it really is. */
function nameStop(steps, name) {
  for (const s of steps) for (const k of ['instruction', 'verbal_pre_transition_instruction', 'verbal_transition_alert_instruction', 'verbal_succinct_transition_instruction', 'verbal_post_transition_instruction']) if (s[k]) s[k] = s[k].replace(/your destination/gi, () => name);
  const end = steps[steps.length - 1];
  Object.assign(end, { stop: name, instruction: `Stop at ${name}`, verbal_transition_alert_instruction: `Stop at ${name}.`, verbal_pre_transition_instruction: `${name} is just ahead.` });
}
function parseTrip(trip, mode, via) {
  const coords = [], steps = [], stops = [], unit = trip.units === 'miles' ? 1609.344 : 1000;
  for (const leg of trip.legs) {
    const pts = decode(leg.shape), base = coords.length ? coords.length - 1 : 0;
    coords.push(...(coords.length ? pts.slice(1) : pts));
    for (const m of leg.maneuvers) steps.push({ ...m, begin: m.begin_shape_index + base, end: m.end_shape_index + base, meters: m.length * unit });
    if (via && leg !== trip.legs[trip.legs.length - 1]) nameStop(steps, via.name), stops.push(coords.length - 1);
  }
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + distance(coords[i - 1], coords[i]));
  const s = trip.summary;
  return { mode, coords, cum, steps, stops, meters: s.length * unit, seconds: s.time, toll: s.has_toll, ferry: s.has_ferry, highway: s.has_highway, bbox: [[s.min_lon, s.min_lat], [s.max_lon, s.max_lat]] };
}
export async function route(from, to, mode, opts = {}, signal) {
  const points = [from, ...(opts.via ? [opts.via.coord] : []), to], ready = offline.covers(...points);
  if (!ready) return liveRoute(from, to, mode, opts, signal, opts.quick ? 7000 : undefined).catch(e => { if (navigator.onLine === false && offline.saved().length) e.code = 'outside'; throw e; });
  return orSaved(() => liveRoute(from, to, mode, opts, signal, opts.quick ? 4000 : 8000), async () => {
    const r = await offline.route(points, mode, { useTolls: opts.useTolls, useHighways: opts.useHighways, useFerries: opts.useFerries, heading: opts.heading });
    if (r.error) throw Object.assign(new Error(r.error), { code: { none: 442, far: 171 }[r.error] || r.error });
    return [fromSaved(r.legs, mode, opts.via)];
  }, signal);
}
/** Puts directions worked out on the phone into the same shape as the live router's. */
function fromSaved(legs, mode, via) {
  const coords = [], steps = [], stops = [];
  legs.forEach((leg, i) => {
    const base = coords.length ? coords.length - 1 : 0; coords.push(...(coords.length ? leg.coords.slice(1) : leg.coords));
    for (const m of leg.steps) steps.push({ ...m, begin: m.begin + base, end: m.end + base });
    if (i < legs.length - 1) nameStop(steps, via.name), stops.push(coords.length - 1);
  });
  const cum = [0]; for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + distance(coords[i - 1], coords[i]));
  const lon = coords.map(c => c[0]), lat = coords.map(c => c[1]), sum = k => legs.reduce((t, l) => t + l[k], 0), any = k => legs.some(l => l[k]), low = a => a.reduce((x, y) => Math.min(x, y)), high = a => a.reduce((x, y) => Math.max(x, y));
  return { mode, offline: true, coords, cum, steps, stops, meters: cum[cum.length - 1], seconds: sum('seconds'), toll: any('toll'), ferry: any('ferry'), highway: any('highway'), bbox: [[low(lon), low(lat)], [high(lon), high(lat)]] };
}
async function liveRoute(from, to, mode, opts, signal, timeout) {
  const costing = COSTING[mode], o = {};
  // use_ only makes something less likely; exclude_ rules it out.
  if (mode === 'drive' && !opts.useTolls) { o.use_tolls = 0; o.exclude_tolls = true; }
  if (mode === 'drive' && !opts.useHighways) { o.use_highways = 0; o.exclude_highways = true; }
  if (!opts.useFerries) { o.use_ferry = 0; o.exclude_ferries = true; }
  const start = { lon: from[0], lat: from[1] };
  if (opts.heading != null) Object.assign(start, { heading: Math.round(opts.heading), heading_tolerance: 60 });
  const body = {
    locations: [start, ...(opts.via ? [{ lon: opts.via.coord[0], lat: opts.via.coord[1] }] : []), { lon: to[0], lat: to[1] }], costing, costing_options: { [costing]: o }, units: settings.units === 'mi' ? 'miles' : 'kilometers', // also the units it uses in spoken directions
   
    language: navigator.language === 'en-GB' ? 'en-GB' : 'en-US', alternates: opts.single ? 0 : 2, turn_lanes: mode === 'drive',
  };
  // A plain-text body keeps this a simple cross-origin request.
  const ask = () => getJSON(VALHALLA + '/route', { method: 'POST', body: JSON.stringify(body), signal, timeout });
  const data = await ask().catch(e => { // nowhere to go without them (an island, say), so use as little as possible instead
    if (e.code !== 442 || !Object.keys(o).length) throw e;
    for (const k of Object.keys(o)) if (k.startsWith('exclude_')) delete o[k];
    return ask();
  });
  return [data.trip, ...(data.alternates || []).map(a => a.trip)].map(t => parseTrip(t, mode, opts.via));
}
/** Places of one kind close to the road ahead, looking further only when there are too few. */
export async function alongRoute(cat, coords, cum, index) {
  const c = CATEGORIES.find(x => x.id === cat);
  for (const reach of [4000, 15000, 50000]) {
    const pts = []; let next = 0, i = index;
    for (; i < coords.length && cum[i] - cum[index] <= reach; i++) if (cum[i] - cum[index] >= next) { pts.push(coords[i]); next = cum[i] - cum[index] + reach / 40; }
    pts.push(coords[Math.min(i, coords.length - 1)]);
    const data = await overpass(`[out:json][timeout:20];nwr(around:500,${pts.map(([lon, lat]) => lat.toFixed(5) + ',' + lon.toFixed(5)).join(',')})${c.q};out center tags;`);
    if (data.remark && !data.elements.length) throw new Error(data.remark);
    if (data.elements.length >= 8 || i >= coords.length || reach === 50000) return data.elements.map(e => fromOSM(e, c.label + ' (unnamed)')).filter(p => p.coord[0] != null);
  }
}
/** Extra seconds each stop would add to the trip. null where the router can't reach it. */
export async function detours(from, places, to, mode) {
  const at = ([lon, lat]) => ({ lon, lat }), n = places.length, stops = places.map(p => at(p.coord));
  const m = (await getJSON(VALHALLA + '/sources_to_targets', { method: 'POST', body: JSON.stringify({ sources: [at(from), ...stops], targets: [...stops, at(to)], costing: COSTING[mode] }) })).sources_to_targets;
  const t = (a, b) => m[a]?.[b]?.time ?? NaN, extra = i => t(0, i) + t(i + 1, n) - t(0, n);
  return places.map((p, i) => (Number.isFinite(extra(i)) ? Math.max(0, extra(i)) : null));
}
/** What each stretch of a drive is like: road type, usual speed, posted limit (0 when not mapped). */
export async function routeEdges(coords, cum) {
  const out = [];
  for (let from = 0; from < coords.length - 1;) {
    let to = from + 1;
    while (to < coords.length - 1 && cum[to] - cum[from] < 120000 && to - from < 12000) to++;
    if (from) await new Promise(r => setTimeout(r, 1000)); // long trips take several requests; stay within fair use
    const data = await getJSON(VALHALLA + '/trace_attributes', {
      method: 'POST',
      body: JSON.stringify({ shape: coords.slice(from, to + 1).map(([lon, lat]) => ({ lon, lat })), costing: 'auto', shape_match: 'walk_or_snap', units: 'kilometers', filters: { attributes: ['edge.speed', 'edge.speed_limit', 'edge.road_class', 'edge.density', 'edge.length', 'edge.begin_shape_index', 'edge.end_shape_index'], action: 'include' } }),
    });
    for (const e of data.edges) if (e.speed > 0) out.push({ from: e.begin_shape_index + from, to: e.end_shape_index + from, meters: e.length * 1000, speed: e.speed, limit: e.speed_limit > 0 && e.speed_limit < 200 ? e.speed_limit : 0, cls: e.road_class, density: e.density || 0 });
    from = to;
  }
  return out;
}

/* ---------- this device's storage ---------- */
export const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('route.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('route.' + k, JSON.stringify(v)); } catch { /* storage full or blocked */ } },
};
export const settings = {
  units: /^en-(US|GB|LR)$/i.test(navigator.language) ? 'mi' : 'km', theme: 'auto', d3: true, voice: true, transitSigns: true, cameras: true, speedAlert: true, useTolls: true, useHighways: true, useFerries: true,
  ...store.get('settings', {}),
};
export const saveSettings = patch => { Object.assign(settings, patch); store.set('settings', settings); };

/* ---------- formatting ---------- */
export function fmtDist(m) {
  if (settings.units === 'mi') {
    const ft = m * 3.28084, mi = m / 1609.344;
    return ft < 1000 ? `${Math.max(0, Math.round(ft / 50) * 50)} ft` : `${mi < 10 ? mi.toFixed(1) : Math.round(mi).toLocaleString()} mi`;
  }
  return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${m < 10000 ? (m / 1000).toFixed(1) : Math.round(m / 1000).toLocaleString()} km`;
}
export function sayDist(m) {
  if (settings.units === 'mi') {
    const mi = m / 1609.344;
    if (mi < 0.19) return `${Math.max(50, Math.round(m * 3.28084 / 50) * 50)} feet`;
    if (mi < 0.38) return 'a quarter mile';
    if (mi < 0.63) return 'half a mile';
    if (mi < 0.88) return 'three quarters of a mile';
    return Math.round(mi) === 1 ? '1 mile' : `${Math.round(mi)} miles`;
  }
  return m < 1000 ? `${Math.max(50, Math.round(m / 50) * 50)} meters` : Math.round(m / 1000) === 1 ? '1 kilometer' : `${Math.round(m / 1000)} kilometers`;
}
export function fmtTime(s) {
  const min = Math.max(1, Math.round(s / 60));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} hr${min % 60 ? ` ${min % 60} min` : ''}`;
}
/** Short enough to sit beside two other numbers, even for a trip that takes days. */
export function fmtShort(s) {
  const min = Math.max(1, Math.round(s / 60)), h = Math.floor(min / 60);
  return min < 60 ? `${min} min` : h < 100 ? `${h}h${min % 60 ? ` ${min % 60}m` : ''}` : `${Math.floor(h / 24)}d ${h % 24}h`;
}
/** The day you'd arrive, when it isn't today. */
export function fmtDay(s, from = Date.now()) {
  const a = new Date(+from + s * 1000), days = Math.round((new Date(a.getFullYear(), a.getMonth(), a.getDate()) - new Date().setHours(0, 0, 0, 0)) / 864e5);
  return days <= 0 ? '' : days === 1 ? 'tomorrow' : a.toLocaleDateString([], days < 7 ? { weekday: 'short' } : { day: 'numeric', month: 'short' });
}
export const fmtClock = (s, from = Date.now()) => new Date(+from + s * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export const toSpeed = ms => Math.round(ms * (settings.units === 'mi' ? 2.23694 : 3.6));
export const limitNumber = kmh => (settings.units === 'mi' ? Math.round(kmh / 1.609344) : kmh);
