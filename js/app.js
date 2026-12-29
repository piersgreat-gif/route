import * as maplibregl from '../vendor/maplibre-gl.mjs';
import { buildStyle, loadImages, poiFilter, POI_GROUPS, TRANSIT } from './map-style.js';
import { icon } from './icons.js';
import * as api from './services.js';
import { settings, saveSettings, store, fmtDist, fmtTime, fmtShort, fmtDay, fmtClock, distance, bearing } from './services.js';
import { Navigator, project, laneHint, hush } from './nav.js';
import * as reports from './reports.js';
import * as traffic from './traffic.js';
import * as offline from './offline.js';
import * as live from './live.js';
import * as flights from './flights.js';
import * as transit from './transit.js';
import * as plans from './plans.js';
import { ParkWatch } from './parking.js';
import { Cameras, SpeedWatch, BANNED } from './cameras.js';

maplibregl.setWorkerUrl(new URL('../vendor/maplibre-gl-worker.mjs', import.meta.url).href);

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const wide = matchMedia('(min-width: 760px)'), sysDark = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => settings.theme === 'dark' || (settings.theme === 'auto' && sysDark.matches);

/* ================= map ================= */
maplibregl.addProtocol('saved', offline.serve);
let satellite = false;
const savedView = store.get('view', null);
const map = new maplibregl.Map({
  container: 'map', style: buildStyle({ dark: isDark(), signs: settings.transitSigns, saved: offline.saved().length > 0 }), center: savedView?.center || [0, 25], zoom: savedView?.zoom ?? 1.4,
  pitch: settings.d3 ? 50 : 0, maxPitch: 70, attributionControl: false, pixelRatio: Math.min(devicePixelRatio, 2), // sharper than this costs phones a lot and shows very little
});
map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-left');
map.on('style.load', async () => {
  tilt(true);
  for (const [id, img, o] of await loadImages()) if (!map.hasImage(id)) map.addImage(id, img, o);
  if (!map.getSource('route')) {
    map.addSource('route', { type: 'geojson', lineMetrics: true, data: routeData });
    const line = (id, alt, color, width) => map.addLayer({ id, type: 'line', source: 'route', filter: ['==', ['get', 'alt'], alt ?? 'none'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': color || '#f0a020', 'line-width': ['interpolate', ['linear'], ['zoom'], 6, width * 0.5, 14, width, 18, width * 2] } }, 'water-name');
    line('alt-case', true, '#ffffff', 9); line('alt-line', true, '#8fb4e6', 6);
    line('route-case', false, '#0747a6', 10); line('route-line', false, '#2b83ff', 7);
    line('route-slow', undefined, '', 7);
    map.addSource('journey', { type: 'geojson', data: journeyData });
    const legs = (id, walk, paint) => map.addLayer({ id, type: 'line', source: 'journey', filter: ['all', ['==', ['geometry-type'], 'LineString'], ['==', ['get', 'walk'], walk]], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint }, 'water-name');
    legs('journey-case', false, { 'line-color': '#ffffff', 'line-width': 9 }); legs('journey-ride', false, { 'line-color': ['get', 'color'], 'line-width': 6 });
    legs('journey-walk', true, { 'line-color': '#2b83ff', 'line-width': 5, 'line-dasharray': [0.1, 1.7] });
    map.addLayer({ id: 'journey-stops', type: 'circle', source: 'journey', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': ['case', ['get', 'big'], 6, 3], 'circle-color': '#ffffff', 'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': ['case', ['get', 'big'], 3, 1.5] } });
    map.addSource('areas', { type: 'geojson', data: areaData });
    map.addLayer({ id: 'areas-fill', type: 'fill', source: 'areas', paint: { 'fill-color': '#2b83ff', 'fill-opacity': ['case', ['get', 'pick'], 0.14, 0.06] } }, 'water-name');
    map.addLayer({ id: 'areas-line', type: 'line', source: 'areas', paint: { 'line-color': ['case', ['get', 'pick'], '#0a6cf0', '#1d8a4a'], 'line-width': 2.5 } }, 'water-name');
    map.addSource('flown', { type: 'geojson', data: flownData });
    map.addLayer({ id: 'flown', type: 'line', source: 'flown', layout: { 'line-cap': 'round', 'line-join': 'round' }, filter: ['!', ['get', 'ahead']], paint: { 'line-color': '#f59300', 'line-width': 3 } });
    map.addLayer({ id: 'flown-ahead', type: 'line', source: 'flown', filter: ['get', 'ahead'], paint: { 'line-color': '#f59300', 'line-width': 2.5, 'line-dasharray': [1.5, 2], 'line-opacity': 0.75 } });
    map.addSource('planes', { type: 'geojson', data: planeData, attribution: '<a href="https://www.adsb.lol" target="_blank" rel="noopener">Flights: adsb.lol</a>' });
    map.addLayer({ id: 'planes', type: 'symbol', source: 'planes',
      layout: { visibility: flightsOn() ? 'visible' : 'none', 'icon-image': ['concat', 'fly-', ['get', 'kind'], ['case', ['get', 'pick'], '-pick', '']], 'icon-size': ['interpolate', ['linear'], ['zoom'], 5, 0.45, 8, 0.75, 12, 1.1], 'icon-rotate': ['get', 'track'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'symbol-sort-key': ['case', ['get', 'pick'], 1, 0],
        'text-field': ['step', ['zoom'], ['case', ['get', 'pick'], ['get', 'call'], ''], 8, ['get', 'call']], 'text-font': ['Noto Sans Regular'], 'text-size': 11.5, 'text-anchor': 'top', 'text-offset': [0, 1.5], 'text-optional': true },
      paint: { 'icon-opacity': ['case', ['get', 'old'], 0.45, 1], 'text-color': isDark() || satellite ? '#ffffff' : '#262523', 'text-halo-color': isDark() || satellite ? 'rgba(0,0,0,.8)' : '#ffffff', 'text-halo-width': 1.4 } });
    map.setFilter('route-slow', ['has', 'slow']); map.setPaintProperty('route-slow', 'line-color', ['match', ['get', 'slow'], 2, '#d8363c', '#f0a020']);
  }
});
let areaData = { type: 'FeatureCollection', features: [] };
let journeyData = { type: 'FeatureCollection', features: [] };
let routeData = { type: 'FeatureCollection', features: [] };
let tilted = false;
function tilt(force) {
  const t = map.getPitch() > 15;
  if ((t === tilted && !force) || !map.getLayer('building-3d')) return;
  tilted = t; map.setPaintProperty('building-3d', 'fill-extrusion-opacity', t ? (nav ? 0.62 : 0.9) : 0); // see-through while driving so the road ahead stays visible
  if (map.getLayer('poi')) map.setLayoutProperty('poi', 'visibility', nav ? 'none' : 'visible'); // no shop labels in the way while driving
}
map.on('pitch', () => tilt());
const r0 = (r, a, b) => r.coords.slice(a, b + 1);
function drawRoutes(routes, active = 0, from) {
  routeData = {
    type: 'FeatureCollection',
    features: [
      ...routes.map((r, i) => ({ type: 'Feature', properties: { alt: i !== active, i }, geometry: { type: 'LineString', coordinates: from ? [from.point, ...r.coords.slice(from.index + 1)] : r.coords } })),
      ...(routes[active]?.forecast?.slow || []).map(s => ({ level: s.level, c: from ? [...(from.index >= s.from && from.index < s.to ? [from.point] : []), ...r0(routes[active], Math.max(s.from, from.index + 1), s.to)] : r0(routes[active], s.from, s.to) }))
        .filter(x => x.c.length > 1).map(x => ({ type: 'Feature', properties: { slow: x.level }, geometry: { type: 'LineString', coordinates: x.c } })),
    ],
  };
  map.getSource('route')?.setData(routeData);
}
function drawJourney(trip) {
  const line = l => ({ type: 'Feature', properties: { walk: !l.ride, color: l.bg || '' }, geometry: { type: 'LineString', coordinates: l.coords } }), dot = (c, l, big) => ({ type: 'Feature', properties: { big, color: l.bg }, geometry: { type: 'Point', coordinates: c } });
  journeyData = { type: 'FeatureCollection', features: trip ? [...trip.legs.filter(l => l.coords.length > 1).map(line), ...trip.rides.flatMap(l => [...l.stops.map(s => dot(s.coord, l, false)), dot(l.from.coord, l, true), dot(l.to.coord, l, true)])] : [] };
  map.getSource('journey')?.setData(journeyData);
}
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let revealing = 0;
/** Draws the chosen route along its length, start to finish. */
function revealRoute() {
  const id = ++revealing, parts = [['route-case', '#0747a6'], ['route-line', '#2b83ff']];
  const paint = p => parts.forEach(([l, c]) => map.getLayer(l) && map.setPaintProperty(l, 'line-gradient', p >= 1 ? undefined : ['step', ['line-progress'], c, Math.max(0.0001, p), 'rgba(0,0,0,0)']));
  if (calm.matches || document.hidden) return paint(1);
  const t0 = performance.now();
  const frame = now => {
    const k = id === revealing ? Math.min(1, Math.max(0, now - t0) / 1000) : 1;
    paint(1 - (1 - k) ** 3);
    if (k < 1) requestAnimationFrame(frame);
  };
  paint(0); requestAnimationFrame(frame);
}
const applyStyle = () => {
  document.documentElement.toggleAttribute('data-dark', isDark());
  document.querySelector('meta[name=theme-color]').content = isDark() ? '#1c1e21' : '#f6f3ec';
  map.setStyle(buildStyle({ dark: isDark(), satellite, signs: settings.transitSigns, saved: offline.saved().length > 0 }), { diff: false });
};
document.documentElement.toggleAttribute('data-dark', isDark());
sysDark.addEventListener('change', () => settings.theme === 'auto' && applyStyle());

const sheetPad = () => (wide.matches ? { left: 420, top: 70, right: 80, bottom: 50 } : { left: 40, right: 92, top: 74, bottom: Math.min(innerHeight * 0.5, innerHeight - sheetY) + 30 });
// Offsets rather than camera padding: MapLibre keeps padding between moves and would add it to every later fit.
const offsetFor = p => [(p.left - p.right) / 2, (p.top - p.bottom) / 2];
const flyTo = (c, zoom = 16) => map.flyTo({ center: c, zoom: Math.max(map.getZoom(), zoom), offset: offsetFor(sheetPad()), pitch: settings.d3 ? 50 : 0, bearing: 0, duration: 1400 });
const fit = (coords, max = 16) => map.fitBounds(coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0])), { padding: sheetPad(), pitch: 0, bearing: 0, maxZoom: max, duration: 1100 });

/** Centre of the part of the map you can actually see, or your own position when it's close to that. */
function searchCentre() {
  const o = offsetFor(sheetPad()), c = map.unproject([innerWidth / 2 + o[0], innerHeight / 2 + o[1]]);
  return me && distance(me.coord, [c.lng, c.lat]) < 1500 ? { lng: me.coord[0], lat: me.coord[1], mine: true } : { lng: c.lng, lat: c.lat };
}
const foundText = v => (v.list.length < 40 ? `${v.list.length} found` : v.center.mine ? '40 closest to you' : '40 closest to the middle of the map');
let pins = [];
const clearPins = () => { pins.forEach(m => m.remove()); pins = []; };
function pin(coord, { color = '#d5383d', ic = 'map-pin', onClick } = {}) {
  const el = document.createElement('div'); el.className = 'pinbox';
  el.innerHTML = `<div class="pin" style="--c:${color};--n:${Math.min(pins.length, 20)}">${icon(ic, 17)}</div>`;
  if (onClick) el.addEventListener('click', e => { e.stopPropagation(); onClick(); });
  pins.push(new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(coord).addTo(map));
}

/* ================= location ================= */
let shownFrom = null; // where we were when on-screen distances were last worked out
let gliding = 0;
/** Moves the position marker smoothly between GPS fixes, in step with the camera. */
function glide(coord, heading, ms = 950) {
  const id = ++gliding, a = meMarker.getLngLat(), h0 = meMarker.getRotation(), turn = heading == null ? 0 : ((heading - h0 + 540) % 360 + 360) % 360 - 180;
  const put = k => { meMarker.setLngLat([a.lng + (coord[0] - a.lng) * k, a.lat + (coord[1] - a.lat) * k]); meMarker.setRotation(h0 + turn * k); };
  if (calm.matches || document.hidden || distance([a.lng, a.lat], coord) > 250) return put(1);
  const t0 = performance.now();
  const frame = now => { if (id !== gliding) return; const k = Math.min(1, Math.max(0, now - t0) / ms); put(k); if (k < 1) requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
}
let native = 0; // when the Android app last sent a fix itself, with its exact age
/** When a fix was measured. A phone's clock can disagree with the satellites, so an odd answer is swapped for a typical delay. */
const measured = p => { const age = Date.now() - p.timestamp; return Date.now() - (age >= 0 && age < 4000 ? age : 700); };
let me = null, watchId = null, meMarker = null, waiting = [];
function onFix(p) {
  if (nav && !p.native && Date.now() - native < 3000) return; // the app's own fixes are better, and mixing two sources makes the arrow jitter
  const c = p.coords;
  me = { coord: [c.longitude, c.latitude], accuracy: c.accuracy, speed: c.speed, heading: c.heading != null && !Number.isNaN(c.heading) ? c.heading : null, at: measured(p) };
  parking?.add(me); keepSpot();
  if (!meMarker) {
    const el = document.createElement('div'); el.className = 'me'; el.title = 'Your location';
    meMarker = new maplibregl.Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat(me.coord).addTo(map);
    store.set('located', true); day.at = 0; day.id++; day.busy = false; // plans can be timed from here now
    setTimeout(() => (view().q && $('q') ? view().run?.(0) : rerender('home')));
  }
  waiting.splice(0).forEach(w => w.resolve(me));
  $('btn-locate').innerHTML = icon('locate-fixed');
  if (nav) return nav.update(me);
  glide(me.coord);
  if (shownFrom && distance(shownFrom, me.coord) > 40) ['home', 'results', 'place'].forEach(rerender);
}
function onFixError(e) {
  const msg = e.code === 1 ? 'Location is blocked. Allow it for Route in your ' + (window.RouteNative ? 'phone’s app settings.' : 'browser’s site settings.') : 'Your location isn’t available right now.';
  if (e.code === 1) { navigator.geolocation.clearWatch(watchId); watchId = null; }
  waiting.splice(0).forEach(w => w.reject(new Error(msg)));
  if (nav) alertBar('triangle-alert', 'GPS signal lost', 4000);
}
function locate() {
  if (me) return Promise.resolve(me);
  if (!('geolocation' in navigator) || !isSecureContext) return Promise.reject(new Error('Location needs a secure (https) address.'));
  return new Promise((resolve, reject) => {
    waiting.push({ resolve, reject });
    if (watchId == null) watchId = navigator.geolocation.watchPosition(onFix, onFixError, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
  });
}
$('btn-locate').onclick = () => locate().then(m => flyTo(m.coord, 16)).catch(e => toast(e.message));
// Only start on its own when permission was already given on an earlier visit.
// The Android app doesn't report that reliably, so there it goes by whether location has worked before.
let touched = false; map.on('movestart', e => { if (e.originalEvent) touched = true; });
(navigator.permissions?.query({ name: 'geolocation' }) || Promise.reject()).catch(() => ({})).then(p => {
  if (p.state === 'granted' || (window.RouteNative && store.get('located', false))) return locate().then(m => {
    if (!savedView || (!touched && !nav && stack.length === 1 && distance(savedView.center, m.coord) > 3000)) flyTo(m.coord, 14); // don't open on wherever the map was left
    rerender('home');
  });
}).catch(() => {});

/* ================= sheet and views ================= */
const sheet = $('sheet'), head = $('sheet-head'), body = $('sheet-body');
let sheetY = 0, snapName = 'half', items = [];
const snaps = () => ({ full: 24, half: Math.round(innerHeight * 0.52), peek: innerHeight - 100 });
function snap(name) {
  snapName = name; sheetY = snaps()[name];
  sheet.classList.toggle('short', name !== 'full'); if (name !== 'full') body.scrollTop = 0; // below full height, a swipe anywhere moves the panel
  sheet.style.setProperty('--y', sheetY + 'px'); sheet.style.setProperty('--y-pad', sheetY + 'px');
}
addEventListener('resize', () => snap(snapName));
{
  let start = null;
  sheet.addEventListener('pointerdown', e => {
    const list = body.contains(e.target), field = e.target.closest('input, select, textarea');
    if (wide.matches || start || (list && (e.pointerType === 'mouse' || field || (snapName === 'full' && body.scrollTop > 0)))) return;
    if (field && (e.pointerType === 'mouse' || field === document.activeElement)) return; // selecting text
    start = { id: e.pointerId, list, x: e.clientX, y: e.clientY, base: sheetY, moved: false, last: e.clientY, t: e.timeStamp, v: 0 };
  });
  // At full height the list scrolls as normal, except pulling down from its top, which lowers the panel.
  body.addEventListener('touchmove', e => { if (start?.list && e.cancelable && (start.moved || (snapName === 'full' && e.touches[0].clientY > start.y))) e.preventDefault(); }, { passive: false });
  $('grab').onclick = () => snap(snapName === 'half' ? 'full' : 'half');
  addEventListener('pointermove', e => {
    if (!start || e.pointerId !== start.id) return;
    const d = e.clientY - start.y;
    if (e.timeStamp > start.t) { start.v = 0.6 * (e.clientY - start.last) / (e.timeStamp - start.t) + 0.4 * start.v; start.last = e.clientY; start.t = e.timeStamp; }
    if (!start.moved && Math.abs(e.clientX - start.x) > Math.max(8, Math.abs(d))) { start = null; return; } // a sideways swipe
    if (!start.moved && (Math.abs(d) < 6 || (start.list && snapName === 'full' && d < 0))) return;
    if (!start.moved) try { sheet.setPointerCapture(e.pointerId); } catch {}
    start.moved = true; sheet.classList.add('drag');
    sheetY = Math.min(innerHeight - 92, Math.max(24, start.base + d)); sheet.style.setProperty('--y', sheetY + 'px');
  });
  const up = e => {
    if (!start || e.pointerId !== start.id) return;
    const s = start; start = null; sheet.classList.remove('drag');
    if (!s.moved) return;
    const pos = snaps(), dir = Math.sign(e.clientY - s.y), names = ['full', 'half', 'peek'];
    let n = names.reduce((a, b) => (Math.abs(pos[b] - sheetY) < Math.abs(pos[a] - sheetY) ? b : a));
    const flick = Math.abs(s.v) > 0.45 && e.timeStamp - s.t < 120;
    if (n === snapName && (flick || Math.abs(e.clientY - s.y) > 40)) n = names[Math.min(2, Math.max(0, names.indexOf(n) + dir))];
    snap(n);
    addEventListener('click', ev => { ev.stopPropagation(); ev.preventDefault(); }, { capture: true, once: true });
    setTimeout(() => dispatchEvent(new Event('click')), 0); // clears the guard when no click follows
  };
  addEventListener('pointerup', up); addEventListener('pointercancel', up);
}

const stack = [{ name: 'home' }];
const view = () => stack[stack.length - 1];
let token = 0; // bumps on every view change so late replies can't draw over a newer view
history.replaceState({ depth: 0 }, '');
function go(name, data = {}, height = 'half') {
  stack.push({ name, ...data, height });
  history.pushState({ depth: stack.length - 1 }, '');
  show();
}
const back = () => history.back();
addEventListener('popstate', e => {
  if (nav) stopNav();
  if ($('dialog').open) $('dialog').close();
  const depth = e.state?.depth ?? 0;
  if (depth >= stack.length) return history.go(stack.length - 1 - depth);
  stack.length = depth + 1; show();
});
// New views ease in once their content is ready; quiet refreshes of the same view don't.
let entering = false;
new MutationObserver(() => {
  if (!entering || (body.querySelector('.skel') && !body.querySelector('.actions, .ends'))) return;
  entering = false; body.classList.remove('enter'); void body.offsetWidth; body.classList.add('enter');
  setTimeout(() => body.classList.remove('enter'), 900);
}).observe(body, { childList: true });
function show() {
  entering = true; if (!calm.matches) head.animate([{ opacity: 0, translate: '0 8px' }, { opacity: 1, translate: '0 0' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
  token++; clearPins(); drawRoutes([]); drawJourney(null); clearTimeout(boardT); $('btn-area').hidden = true; if (areaData.features.length) showArea();
  const v = view(); items = []; body.scrollTop = 0; shownFrom = from();
  snap(v.height || 'half'); VIEWS[v.name](v); flightsShow(); carPin?.setDraggable(!!v.place?.parked);
}
const rerender = name => { if (view().name === name && !nav) { shownFrom = from(); items = []; VIEWS[name](view(), true); } };
const ref = x => items.push(x) - 1;
const spinner = '<div class="skel list" role="status" aria-label="Loading">' + '<div class="row"><i class="o"></i><div><i></i><i class="s"></i></div></div>'.repeat(3) + '</div>';
const failed = what => `<div class="empty"><b>${esc(what)}</b>Check your connection. The map services may also be busy.<br><button data-act="retry">Try again</button></div>`;
const closeBtn = '<button class="round" data-act="back" aria-label="Close">' + icon('x', 19) + '</button>';
const titleBar = (t, sub = '') => `<div class="title"><div><h1>${esc(t)}</h1>${sub ? `<p>${esc(sub)}</p>` : ''}</div>${closeBtn}</div>`;
const badge = (ic, color) => `<span class="badge" style="--c:${color}">${icon(ic, 17)}</span>`;
const from = () => me?.coord;

function placeLook(p) {
  const k = (p.kind || '').toLowerCase().replace(/ /g, '_');
  return Object.values(POI_GROUPS).find(g => g.classes.includes(k)) || { icon: 'map-pin', color: '#74808d' };
}
function placeRow(p, act = 'open', extra) {
  const l = extra || placeLook(p), d = from() ? fmtDist(distance(from(), p.coord)) : '';
  return `<button class="row" data-act="${act}" data-i="${ref(p)}">${badge(l.icon, l.color)}<div><b>${esc(p.label || p.name)}</b><small>${esc(p.label ? p.name : [p.kind, p.by !== p.name && p.by, p.address].filter(Boolean).join(' · '))}</small></div><span class="end">${d}</span></button>`;
}
const searchBox = (ph, value = '') => `<label class="search">${icon('search', 20)}<input id="q" type="search" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="${esc(ph)}" aria-label="${esc(ph)}" value="${esc(value)}"><button data-act="clear" aria-label="Clear search" ${value ? '' : 'hidden'}>${icon('x', 18)}</button></label>`;

let typing, abort, touching = false;
for (const [e, on] of [['pointerdown', true], ['touchstart', true], ['touchend', false], ['touchcancel', false], ['mouseup', false]]) addEventListener(e, x => { if (e !== 'pointerdown' || x.pointerType === 'mouse') touching = on; }, { capture: true, passive: true });
const untouched = async () => { if (!touching) return; while (touching) await new Promise(r => setTimeout(r, 60)); await new Promise(r => setTimeout(r, 120)); }; // the tap itself lands just after the finger lifts
/** Search around you. The map's own area is used only without a location, or when asked for. */
function searchNear(v) {
  const c = map.getCenter(), z = map.getZoom(), away = me && z > 8 && distance(me.coord, [c.lng, c.lat]) > 30000;
  if (me && !(away && v.here)) return { away, near: { lat: me.coord[1], lng: me.coord[0], zoom: 12 } };
  return { away, map: true, near: z > 4 ? { lat: c.lat, lng: c.lng, zoom: Math.min(12, z) } : null };
}
function wireSearch(v, idle) {
  const q = $('q');
  q.onfocus = () => snap('full');
  q.onkeydown = e => { if (e.key === 'Enter') { q.blur(); run(0, true); } };
  q.oninput = () => { v.q = q.value; head.querySelector('[data-act=clear]').hidden = !q.value; run(200); };
  const run = v.run = (delay, now) => {
    clearTimeout(typing); abort?.abort();
    const text = q.value.trim();
    if (text.length < 2) { items = []; return idle(); }
    typing = setTimeout(async () => {
      abort = new AbortController(); const mine = abort, t = token;
      if (!body.querySelector('.list.hits')) { entering = true; body.innerHTML = spinner; }
      const where = searchNear(v), live = () => !mine.signal.aborted && t === token;
      const show = (found, partial, more, kept) => {
        items = [];
        const cat = v.pick ? null : api.CATEGORIES.find(c => c.label.toLowerCase().startsWith(text.toLowerCase()) || text.toLowerCase().startsWith(c.label.toLowerCase()));
        const top = (where.away ? `<button class="link" data-act="where">${v.here ? 'Search near me instead' : 'Search this part of the map instead'}</button>` : where.map ? '<button class="link" data-act="locate">Turn on location for places near you</button>' : '')
          + (cat ? `<div class="list" style="margin-bottom:10px"><button class="row" data-act="cat" data-cat="${cat.id}">${badge(cat.icon, cat.color)}<div><b>${cat.label} nearby</b><small>Everything mapped, closest first</small></div></button></div>` : '');
        const end = more ? '<p class="note" role="status">Checking for more nearby…</p>' : kept ? '<p class="note">No connection, so this is from your saved map. It doesn’t have house numbers or postcodes.</p>' : partial ? '<p class="note">Some places nearby may be missing. The map service didn’t answer.</p>' : '';
        const html = top + (found.length ? `<div class="list hits">${found.map(p => placeRow(p, v.pick ? 'pick' : 'open')).join('')}</div>${end}` : more ? spinner + '<p class="note" role="status" style="text-align:center">Checking places near you…</p>' : `<div class="empty"><b>No places found for “${esc(text)}”</b>Check the spelling, or add a town or postcode.</div>${end}`);
        body.innerHTML = html;
      };
      try {
        const { list, partial, offline: kept } = await api.search(text, where.near, mine.signal, now, quick => { if (live()) show(quick, false, true); });
        await untouched(); // never swap the list under a finger
        if (!live()) return;
        const early = body.querySelector('.hits') && body.querySelector('[role=status]'), was = early && body.querySelector('.hits').textContent;
        show(list, partial, false, kept);
        const hits = body.querySelector('.hits');
        if (early && hits && hits.textContent !== was) { hits.style.pointerEvents = 'none'; setTimeout(() => { hits.style.pointerEvents = ''; }, 350); } // a tap already on its way was meant for the old list
      } catch (e) { if (!mine.signal.aborted && t === token) { v.retry = () => run(0); body.innerHTML = failed('Search didn’t load'); } }
    }, delay);
  };
  if (v.q) run(0); else idle();
}

const slim = ({ name, address, kind, coord, osm }) => ({ name, address, kind, coord, osm });
const same = (a, b) => a && b && ((a.osm && a.osm === b.osm) || distance(a.coord, b.coord) < 8);
const remember = p => store.set('recents', [slim(p), ...store.get('recents', []).filter(r => !same(r, p))].slice(0, 12));

function homeIdle(v) {
  const saved = store.get('saved', []), recents = store.get('recents', []), home = store.get('home', null), work = store.get('work', null);
  const spot = (key, label, ic, p) => p ? placeRow({ ...p, label }, v.pick ? 'pick' : 'open', { icon: ic, color: '#0a6cf0' }) : v.pick ? '' : `<button class="row" data-act="set" data-key="${key}">${badge(ic, '#0a6cf0')}<div><b>${label}</b><small>Set address</small></div></button>`;
  const cats = api.CATEGORIES.map(c => `<button class="chip" data-act="cat" data-cat="${c.id}">${badge(c.icon, c.color)}${c.label}</button>`);
  const spots = spot('home', 'Home', 'house', home) + spot('work', 'Work', 'briefcase', work);
  const act = v.pick ? 'pick' : 'open', car = store.get('parked', null);
  const parked = v.pick ? '' : car ? `<button class="row" data-act="car">${badge('car', '#1d8a4a')}<div><b>Where you parked</b><small>${esc(['Saved ' + ago(car), car.near].filter(Boolean).join(' · '))}</small></div><span class="end">${from() ? fmtDist(distance(from(), car.coord)) : ''}</span></button>` : me ? `<button class="row" data-act="park">${badge('car', '#1d8a4a')}<div><b>I’ve parked here</b><small>Save this spot so you can walk back to it</small></div></button>` : '';
  body.innerHTML = `
    ${v.pick ? '' : `<div class="chips">${cats.join('')}</div>`}
    ${v.pick === 'from' ? `<div class="list"><button class="row" data-act="pickme">${badge('locate-fixed', '#0a6cf0')}<div><b>My location</b></div></button></div>` : ''}
    ${!me && !v.pick ? `<h2>Get started</h2><div class="list"><button class="row wrap" data-act="locate">${badge('locate-fixed', '#0a6cf0')}<div><b>Turn on location</b><small>Used for directions, sent only to the map services that need it.</small></div></button></div>` : ''}
    ${v.pick ? '' : comingUp()}
    ${parked || spots || saved.length ? `<h2>Saved</h2><div class="list">${parked}${spots}${saved.map(p => placeRow(p, act, { icon: 'star', color: '#e0a100' })).join('')}</div>${v.pick ? '' : '<button class="link" data-act="plans">Home, Work and calendar</button>'}` : ''}
    ${recents.length ? `<h2>Recent</h2><div class="list">${recents.map(p => placeRow(p, act, { icon: 'clock', color: '#8a929b' })).join('')}</div>${v.pick ? '' : '<button class="link" data-act="clearrecents">Clear recents</button>'}` : ''}`;
  if (!v.pick) loadPlans();
}

const hoursText = s => {
  const days = { Mo: 'Mon', Tu: 'Tue', We: 'Wed', Th: 'Thu', Fr: 'Fri', Sa: 'Sat', Su: 'Sun', PH: 'Public holidays' };
  if (s === '24/7') return 'Open 24 hours';
  return s.split(';').map(x => esc(x.trim().replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su|PH)\b/g, d => days[d]).replace(/-/g, '–').replace(/\boff\b/g, 'closed'))).join('<br>');
};

const VIEWS = {
  home(v, again) {
    if (again) { if (!v.q) homeIdle(v); return; }
    head.innerHTML = searchBox('Search for a place or address', v.q);
    wireSearch(v, () => homeIdle(v));
  },
  pick(v) {
    head.innerHTML = `<div class="title" style="margin-bottom:10px"><div><h1>${{ from: 'Start from', to: 'Go to', home: 'Set Home', work: 'Set Work' }[v.pick]}</h1></div>${closeBtn}</div>` + searchBox('Search for a place or address', v.q);
    wireSearch(v, () => homeIdle(v));
    $('q').focus();
  },
  async results(v, again) {
    const cat = api.CATEGORIES.find(c => c.id === v.cat);
    head.innerHTML = titleBar(cat.label, v.list ? foundText(v) : '');
    if (!v.list) {
      body.innerHTML = spinner; const t = token;
      try { v.center ||= searchCentre(); v.list = await api.nearby(v.cat, v.center); } catch { if (t === token) { v.retry = () => VIEWS.results(v); body.innerHTML = failed(`${cat.label} didn’t load`); } return; }
      if (t !== token) return;
      head.innerHTML = titleBar(cat.label, foundText(v));
    }
    if (!v.list.length) { body.innerHTML = '<div class="empty"><b>Nothing mapped here</b>No matches within 12 km. Move the map and search that area.</div>'; return; }
    body.innerHTML = `<div class="list">${v.list.map(p => placeRow(p, 'open', v.cat === 'transit' ? undefined : cat)).join('')}</div>${v.list.offline ? '<p class="note">No connection, so this is from your saved map.</p>' : ''}`;
    if (again) return;
    v.list.forEach(p => pin(p.coord, { color: cat.color, ic: v.cat === 'transit' ? placeLook(p).icon : cat.icon, onClick: () => openPlace(p) }));
    fit([[v.center.lng, v.center.lat], ...v.list.slice(0, 15).map(p => p.coord)]);
  },
  place(v, again) {
    const p = v.place, t = p.tags || {}, saved = store.get('saved', []).some(s => same(s, p));
    const sub = [p.parked ? 'Saved ' + ago(p) : p.kind, from() && fmtDist(distance(from(), p.coord)) + ' away'].filter(Boolean).join(' · ');
    head.innerHTML = titleBar(p.name, sub);
    const phone = (t.phone || t['contact:phone'] || '').split(';')[0].trim(), site = (t.website || t['contact:website'] || t.url || '').split(';')[0].trim();
    const url = /^https?:\/\//i.test(site) ? site : null;
    const info = (ic, main, sub2, href) => { const inner = `${icon(ic, 20)}<div><b>${main}</b>${sub2 ? `<small>${sub2}</small>` : ''}</div>`; return href ? `<a class="row wrap" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${inner}<span class="end">${icon('external-link', 16)}</span></a>` : `<div class="row wrap">${inner}</div>`; };
    const facts = [
      p.address ? info('map-pin', esc(p.address)) : p.near ? info('map-pin', `Near ${esc(p.near)}`) : '',
      p.parked && p.accuracy ? info('locate-fixed', `Within about ${fmtDist(Math.max(settings.units === 'mi' ? 16 : 10, p.accuracy))}`, 'How sure your phone was. Drag the car on the map to put it exactly right.') : p.parked && p.moved ? info('check', 'You placed this yourself') : '',
      t.opening_hours ? info('clock', hoursText(t.opening_hours), 'Hours listed on OpenStreetMap') : '',
      phone ? info('phone', esc(phone), '', 'tel:' + phone.replace(/[^+\d]/g, '')) : '',
      url ? info('globe', esc(new URL(url).hostname.replace(/^www\./, '')), '', url) : '',
      t.cuisine ? info('utensils', esc(api.pretty(t.cuisine.replace(/;/g, ', '))), 'Cuisine') : '',
      t.wheelchair ? info('accessibility', { yes: 'Wheelchair accessible', limited: 'Limited wheelchair access', no: 'Not wheelchair accessible' }[t.wheelchair] || esc(t.wheelchair)) : '',
      t.fee ? info('ticket', t.fee === 'yes' ? 'There is a fee' : t.fee === 'no' ? 'Free' : 'Fee: ' + esc(t.fee)) : '',
      info('locate', `${p.coord[1].toFixed(5)}, ${p.coord[0].toFixed(5)}`, 'Coordinates'),
    ].join('');
    body.innerHTML = `
      <div class="actions">
        <button class="act main" data-act="directions">${icon('corner-up-right')}Directions</button>
        ${p.parked ? `<button class="act" data-act="unpark">${icon('trash-2')}Forget</button>` : `<button class="act" data-act="save" aria-pressed="${saved}">${icon(saved ? 'check' : 'star')}${saved ? 'Saved' : 'Save'}</button>`}
        ${phone ? `<a class="act" href="tel:${esc(phone.replace(/[^+\d]/g, ''))}">${icon('phone')}Call</a>` : ''}
      </div>
      ${boardBlock(v)}
      ${photoStrip('Street photos', v.street, 'No street photos here yet.')}
      ${v.wiki ? `<div class="about">${v.wiki.image ? `<img src="${esc(v.wiki.image)}" alt="">` : ''}<div><p lang="${esc(v.wiki.lang)}">${esc(v.wiki.text)}</p><a href="${esc(v.wiki.url)}" target="_blank" rel="noopener noreferrer">Wikipedia</a> <small class="note">CC BY-SA</small></div></div>` : ''}
      ${v.photos?.length || v.photos === null ? photoStrip('Photos nearby', v.photos, '') : ''}
      ${reviewBlock(v)}
      <h2>Details</h2><div class="list">${facts}</div>
      ${v.loading ? spinner : v.error ? '<p class="note">More details couldn’t be loaded. <button class="link" data-act="retry">Try again</button></p>' : '<p class="note">Place details from OpenStreetMap contributors.</p>'}`;
    if (!again) { const l = placeLook(p); if (!p.parked) pin(p.coord, l.icon === 'map-pin' ? {} : { color: l.color, ic: l.icon }); flyTo(p.coord); loadBoard(v); if (!v.loaded) { enrich(v); loadMedia(v); } }
  },
  directions(v, again) {
    if (!again) v.sel ??= 0;
    const label = p => (p ? p.name : 'Choose a starting point');
    head.innerHTML = titleBar('Directions') + `
      <div class="modes" role="group" aria-label="Travel mode" style="margin-top:10px">${[['drive', 'car', 'Drive'], ['walk', 'footprints', 'Walk'], ['bike', 'bike', 'Cycle'], ...(transit.ON ? [['transit', 'bus', 'Transit']] : [])].map(([m, ic, l]) => `<button data-act="mode" data-mode="${m}" aria-pressed="${v.mode === m}">${icon(ic, 19)}${l}</button>`).join('')}</div>`;
    const ends = `<div class="ends list"><button class="row" data-act="end" data-end="from"><span class="dot"></span><div><b>${esc(label(v.from))}</b></div></button><button class="row" data-act="end" data-end="to"><span class="dot to"></span><div><b>${esc(label(v.to))}</b></div></button><button class="swap" data-act="swap" aria-label="Swap start and destination">${icon('arrow-up-down', 20)}</button></div>`;
    const draw = html => { body.innerHTML = ends + html + (v.mode === 'transit' ? '' : `<h2>Allow</h2><div class="list">${(v.mode === 'drive' ? [['useTolls', 'Tolls'], ['useHighways', 'Motorways']] : []).concat([['useFerries', 'Ferries']]).map(([k, l]) => toggle(k, l)).join('')}</div>`); };
    if (!v.from) return draw('<div class="empty"><b>Where are you starting?</b>Turn on location, or choose a starting point above.</div>');
    if (v.mode === 'transit') return transitView(v, again, draw);
    if (v.routes) {
      const live = v.from.me;
      const secs = r => r.forecast?.seconds ?? r.seconds;
      draw(`<h2>${v.routes.length > 1 ? 'Routes' : 'Route'}</h2><div class="list${again ? '' : ' fresh'}">${v.routes.map((r, i) => `<div class="opt ${i === v.sel ? 'on' : ''}"><button data-act="sel" data-n="${i}" aria-pressed="${i === v.sel}"><b>${fmtTime(secs(r))}${r.forecast && v.known >= 0.5 && i === 0 && v.routes.length > 1 ? '<em>Likely quickest</em>' : ''}</b><small>${fmtDist(r.meters)}${v.by && v.by.target > Date.now() ? '' : ` · ${[fmtClock(secs(r), v.leave || Date.now()), fmtDay(secs(r), v.leave || Date.now())].filter(Boolean).join(' ')} arrival`}${r.toll ? ' · Tolls' : ''}${r.ferry ? ' · Ferry' : ''}<br>${esc(via(r))}${r.forecast?.slowMeters > 300 ? ` · usually slow for ${fmtDist(r.forecast.slowMeters)}` : ''}</small></button>${i === v.sel ? `<button class="go" data-act="${live ? 'start' : 'steps'}">${live ? 'Go' : 'Steps'}</button>` : ''}</div>`).join('')}</div>
        ${byCard(v)}${needed(v)}${live ? '<button class="link" data-act="steps">Show all steps</button>' : ''}${leaveChart(v)}<p class="note">${v.routes[v.sel].offline ? 'No connection, so this was worked out on your phone from your saved map, using usual road speeds. It has no lanes, speed limits, closures or other routes to choose from.' : v.traffic === 'ready' ? `Predicted from measured speeds, covering ${Math.round(v.routes[v.sel].known * 100)}% of this route${traffic.driveCount() ? `, and ${traffic.driveCount()} of your own drives` : ''}. ${v.routes[v.sel].known < 0.95 ? 'The rest uses usual road speeds. ' : ''}Today’s crashes, closures and holidays aren’t included.` : v.mode === 'drive' ? 'Times use usual road speeds.' : ''}</p>`);
      drawRoutes(v.routes, v.sel);
      if (!again) { revealRoute(); pin(v.to.coord); if (!v.from.me) pin(v.from.coord, { color: '#0a6cf0' }); fit(v.routes.flatMap(r => r.bbox)); }
      return;
    }
    if (v.error) return draw(`<div class="empty"><b>${esc(v.error)}</b><button data-act="retry">Try again</button></div>`);
    draw(spinner); getRoutes(v);
  },
  steps(v) {
    head.innerHTML = titleBar('To ' + v.to.name, `${fmtTime(v.route.seconds)} · ${fmtDist(v.route.meters)}`);
    body.innerHTML = `<div class="list">${v.route.steps.map(s => `<button class="row wrap step" data-act="step" data-i="${ref(v.route.coords[s.begin])}">${icon(turnIcon(s.type), 24)}<div><b>${esc(s.instruction)}</b>${s.meters ? `<small>${fmtDist(s.meters)}</small>` : ''}</div></button>`).join('')}</div>`;
    drawRoutes([v.route]); pin(v.to.coord);
  },
  journey: journeyView,
  plans: plansView,
  offline: offlineView,
  flights: flightsView,
  flight: flightView,
  settings() {
    head.innerHTML = titleBar('Map and settings');
    const seg = (key, cur, opts) => `<div class="seg" role="group">${opts.map(([val, l, ic]) => `<button data-act="seg" data-key="${key}" data-val="${val}" aria-pressed="${cur === val}">${ic ? icon(ic, 18) : ''}${l}</button>`).join('')}</div>`;
    body.innerHTML = `${seg('sat', satellite ? 'sat' : 'map', [['map', 'Map', 'map'], ['sat', 'Satellite', 'satellite']])}
      <h2>Your day</h2><div class="list"><button class="row" data-act="plans">${badge('calendar', '#0a6cf0')}<div><b>Home, Work and calendar</b><small>See when to leave</small></div><span class="end">${icon('chevron-right', 18)}</span></button></div>
      <h2>Without a connection</h2><div class="list"><button class="row" data-act="offline">${badge('download', '#1d8a4a')}<div><b>Offline maps</b><small>${offline.job ? 'Downloading' : offline.saved().length ? `${offline.saved().length} saved` : 'Save an area to use with no signal'}</small></div><span class="end">${icon('chevron-right', 18)}</span></button></div>
      <h2>In the sky</h2><div class="list"><button class="row" data-act="flights">${badge('plane', '#4b43c8')}<div><b>Live flights</b><small>See planes overhead and look up a flight</small></div><span class="end">${icon('chevron-right', 18)}</span></button></div>
      <h2>Appearance</h2>${seg('theme', settings.theme, [['auto', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']])}
      <h2>Distances</h2>${seg('units', settings.units, [['mi', 'Miles'], ['km', 'Kilometres']])}
      <h2>On the map</h2><div class="list">${toggle('transitSigns', 'Bus stop and station signs')}</div>
      <h2>Navigation</h2><div class="list">${toggle('voice', 'Voice guidance')}${toggle('cameras', 'Speed camera warnings')}${toggle('speedAlert', 'Tell me when I’m over the limit')}${islandRow()}${toggle('useTolls', 'Use toll roads')}${toggle('useHighways', 'Use motorways')}${toggle('useFerries', 'Use ferries')}</div>
      <p class="note">Cameras and limits come from the open map, so some are missing or out of date. Always follow the signs. Camera warnings stay off in France, Germany, Switzerland, Liechtenstein, Cyprus, North Macedonia and Kuwait, where they’re banned or restricted.</p>
      ${updateBlock()}<h2>Your data</h2><div class="list"><button class="row wrap" data-act="wipe">${badge('trash-2', '#d5383d')}<div><b>Delete everything saved</b><small>Home, Work, when you start, places from your calendar, saved places, where you parked, recents, offline maps, your list of road reports and drive times. Reports already shared stay until they expire.</small></div></button></div>
      <h2>Where the data comes from</h2>
      <p class="note" style="margin:0">Map: OpenStreetMap contributors, via OpenFreeMap. Search: Photon by komoot. Place details: Overpass API. Routes and speed limits: Valhalla, hosted by FOSSGIS. Hills: Terrain Tiles by Mapzen and others. Satellite: Esri World Imagery. Street photos: Panoramax. Other photos: Wikimedia Commons. Reviews: Mangrove. Road reports: other Route drivers. ${transit.ON ? 'Public transport: operators’ own timetables, through <a href="https://transitous.org/sources/" target="_blank" rel="noopener">Transitous</a>. ' : ''}Flights: adsb.lol, under the Open Database License. Usual flight routes and airline names: Virtual Radar Server’s standing data. Usual traffic: National Highways, Department for Transport, New York City and City of Chicago open data. Council borders: Office for National Statistics. Contains public sector information licensed under the Open Government Licence v3.0, and Ordnance Survey data © Crown copyright and database right.</p>`;
  },
};
/** Directions outside the app. Phones with Android 16 can keep them at the top of the screen, if the owner allows it. */
function islandRow() {
  if (!window.RouteNative) return '';
  if (!RouteNative.navigate) return offline.allowed() ? `<div class="row wrap"><div><b>Directions with the screen off</b><small>This needs the newer Route app. Install it again from Route’s website and your saved places stay.${siteLink()}</small></div></div>` : '';
  const s = RouteNative.island(); if (s === 'none') return '';
  return `<button class="row wrap" data-act="island"><div>Directions at the top of the screen<small>${s === 'on' ? 'Allowed. Your phone decides where they show, such as the status bar, Now Bar or island.' : 'Your phone has this switched off for Route. Tap to allow it.'}</small></div><span class="end">${icon('chevron-right', 18)}</span></button>`;
}
/** Says so when something switched off can't be avoided. */
function needed(v) {
  const r = v.routes[v.sel], a = [v.mode === 'drive' && !settings.useTolls && r.toll && 'tolls', v.mode === 'drive' && !settings.useHighways && r.highway && 'motorways', !settings.useFerries && r.ferry && 'ferries'].filter(Boolean);
  return a.length ? `<p class="note">There’s no way there without ${a.join(' or ')}, so this route still uses them.</p>` : '';
}
const toggle = (k, l) => `<button class="row" role="switch" aria-checked="${settings[k]}" data-act="toggle" data-key="${k}"><div>${l}</div><span class="switch"></span></button>`;
const via = r => { const s = [...r.steps].filter(x => x.street_names).sort((a, b) => b.meters - a.meters)[0]; return s ? 'via ' + s.street_names[0] : ''; };
const turnIcon = t => ({ 1: 'arrow-up', 2: 'arrow-up', 3: 'arrow-up', 4: 'flag', 5: 'flag', 6: 'flag', 9: 'arrow-up-right', 10: 'corner-up-right', 11: 'corner-up-right', 12: 'redo-2', 13: 'undo-2', 14: 'corner-up-left', 15: 'corner-up-left', 16: 'arrow-up-left', 18: 'arrow-up-right', 19: 'arrow-up-left', 20: 'arrow-up-right', 21: 'arrow-up-left', 23: 'arrow-up-right', 24: 'arrow-up-left', 25: 'merge', 26: 'rotate-cw', 27: 'arrow-up-right', 28: 'ship', 29: 'ship', 37: 'merge', 38: 'merge' }[t] || 'arrow-up');

﻿/* ---------- flights ---------- */
const sky = { planes: new Map(), at: 0, spot: null, note: '', until: 0 }; // the latest answer from adsb.lol, and the circle it covers
const NONE = { type: 'FeatureCollection', features: [] };
let planeData = NONE, flownData = NONE, pollT, drawT, asked1, before = null, lines = null;
function flightsOn() { return !nav && ['flights', 'flight'].includes(view().name); }
/** Runs whenever the panel changes: planes are only fetched and drawn while a flights panel is open. */
function flightsShow() {
  const on = flightsOn(), was = map.getLayer('planes') && map.getLayoutProperty('planes', 'visibility') !== 'none';
  if (map.getLayer('planes') && on !== was) map.setLayoutProperty('planes', 'visibility', on ? 'visible' : 'none');
  if (view().name !== 'flight') drawFlown(null);
  if (!on) {
    clearTimeout(pollT); clearTimeout(drawT); drawT = null; asked1?.abort(); planeData = NONE; map.getSource('planes')?.setData(NONE);
    if (before && ['home', 'settings'].includes(view().name) && !view().q) map.easeTo({ ...before, duration: 900 }); // back to where the map was
    if (['home', 'settings'].includes(view().name) && !view().q) before = null;
    return;
  }
  if (!flights.allowed()) return;
  lines || flights.airlines().then(a => { lines = a; rerender('flights'); }).catch(() => {});
  if (!drawT) movePlanes();
  pollSoon(view().name === 'flight' ? 1500 : 0);
}
function pollSoon(ms) { clearTimeout(pollT); pollT = setTimeout(poll, Math.max(ms, sky.at + 3000 - Date.now(), sky.until - Date.now())); }
/** The circle to ask about: what the map shows, or around the chosen plane. */
function wantSky() {
  const v = view(), b = map.getBounds(), c = map.getCenter(), p = v.name === 'flight' && v.plane ? flights.where(v.plane) : null;
  const mid = p || [c.lng, c.lat], reach = distance([c.lng, c.lat], [b.getEast(), b.getNorth()]) / flights.NM;
  return { mid, reach: Math.min(flights.REACH, reach * 1.25), short: reach > flights.REACH };
}
async function poll() {
  if (!flightsOn() || !flights.allowed() || document.hidden) return; // coming back to the app starts it again
  const w = wantSky(), v = view(); let next = flights.left != null && flights.left < 100 ? 60e3 : w.reach > 120 ? 30e3 : 15e3; // the daily allowance has to last
  if (v.name === 'flights' && map.getZoom() < 4) { sky.note = 'Zoom in to see planes.'; sky.planes.clear(); return rerender('flights'); }
  asked1?.abort(); const mine = asked1 = new AbortController(); sky.at = Date.now();
  try {
    const got = await flights.around(w.mid, w.reach, mine.signal); if (mine.signal.aborted) return;
    const now = Date.now(), had = sky.planes; sky.planes = new Map(got.map(p => [p.hex, p]));
    for (const p of got) { // new readings are eased in, so planes don't jump
      const o = had.get(p.hex); if (!o) continue; const a = shownAt(o, now), b = flights.where(p, now); if (distance(a, b) < 5000) p.ease = { x: a[0] - b[0], y: a[1] - b[1], t: now };
    }
    sky.spot = w; sky.note = w.short ? `Showing planes within ${fmtDist(flights.REACH * flights.NM)} of the middle of the map.` : ''; sky.loaded = true;
    const cur = view(); if (cur.name === 'flight' && cur.plane) { const p = sky.planes.get(cur.plane.hex); if (p) { cur.plane = p; if (cur.trail && !p.ground) flights.extend(cur.trail, p); } fitLeg(cur); }
  } catch (e) {
    if (mine.signal.aborted) return;
    if (e.status === 429) { next = Math.max(60, e.wait) * 1000; sky.until = Date.now() + next; sky.note = `That’s all of today’s free flight lookups for this internet connection. They’re back around ${hourText(new Date(sky.until))}.`; }
    else sky.note = 'Flights didn’t load. Trying again in a moment.';
  }
  if (!flightsOn()) return;
  pollSoon(next); await untouched(); if (flightsOn()) { rerender('flights'); rerender('flight'); }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && flightsOn()) pollSoon(0); });
map.on('moveend', () => {
  if (view().name !== 'flights' || nav || !flights.allowed()) return; if (sky.loaded) rerender('flights'); const s = sky.spot, w = wantSky();
  if (!s || distance(s.mid, w.mid) / flights.NM + w.reach / 1.25 > s.reach * 1.05 && w.reach / 1.25 < flights.REACH || distance(s.mid, w.mid) / flights.NM > s.reach / 3) pollSoon(700);
});
function shownAt(p, now) {
  const c = flights.where(p, now), k = p.ease ? 1 - (now - p.ease.t) / 2500 : 0; return k > 0 ? [c[0] + p.ease.x * k, c[1] + p.ease.y * k] : c;
}
function movePlanes() {
  clearTimeout(drawT); if (!flightsOn()) { drawT = null; return; }
  const near = map.getZoom() > 10; drawT = setTimeout(movePlanes, near && !calm.matches ? 150 : 1000);
  if (document.hidden) return;
  const now = Date.now(), v = view(), pick = v.name === 'flight' ? v.plane : null, all = [...sky.planes.values()]; if (pick && !sky.planes.has(pick.hex)) all.push(pick);
  planeData = { type: 'FeatureCollection', features: all.map(p => ({ type: 'Feature', properties: { hex: p.hex, kind: p.kind, call: p.call || p.reg || '', track: p.track ?? 0, pick: p.hex === pick?.hex, old: now - p.at > 60e3 }, geometry: { type: 'Point', coordinates: shownAt(p, now) } })) };
  map.getSource('planes')?.setData(planeData);
  if (pick && v.follow) followPlane(v);
}
function followPlane(v, first) {
  if (!first && (touching || (v.moving > Date.now()))) return;
  const ms = first ? 1300 : map.getZoom() > 10 ? 300 : 1000; if (first) v.moving = Date.now() + ms;
  map.easeTo({ center: shownAt(v.plane, Date.now() + ms), offset: offsetFor(sheetPad()), duration: ms, ...(first ? { zoom: Math.max(8.5, Math.min(11, map.getZoom())), pitch: 0, bearing: 0 } : { easing: t => t }) });
}
map.on('dragstart', () => { const v = view(); if (v.name === 'flight' && v.follow) { v.follow = false; rerender('flight'); } });

const feet = ft => `${ft.toLocaleString()} ft` + (settings.units === 'km' ? ` (${Math.round(ft * 0.3048 / 10) * 10} m)` : '');
const heightText = p => (p.ground ? 'On the ground' : p.alt == null ? 'Height not sent' : feet(p.alt) + (p.climb > 250 ? ', climbing' : p.climb < -250 ? ', descending' : ''));
const compass = d => ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(d / 45) % 8];
const planeName = p => p.call || p.reg || 'No callsign';
const oldApp = () => `<div class="empty"><b>This needs the newer Route app</b>Install it again from Route’s website to see flights. Your saved places stay.${siteLink()}</div>`;

function flightsView(v, again) {
  if (!again) {
    before ||= { center: map.getCenter(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() };
    head.innerHTML = titleBar('Flights', 'Planes overhead, live') + (flights.allowed() ? `<div style="margin-top:10px">${searchBox('Flight number or registration', v.q)}</div>` : '');
    if (!flights.allowed()) { body.innerHTML = oldApp(); return; }
    const q = $('q'); q.onfocus = () => snap('full');
    q.oninput = () => { v.q = q.value; v.found = null; head.querySelector('[data-act=clear]').hidden = !q.value; items = []; flightsView(v, true); };
    q.onkeydown = e => { if (e.key === 'Enter') { q.blur(); findFlight(v); } };
    if (!v.opened) { v.opened = true; const z = map.getZoom(), c = z < 6 && me ? me.coord : null; if (z > 8.5 || c || map.getPitch()) map.easeTo({ ...(c ? { center: c } : {}), zoom: z > 8.5 ? 8.5 : c ? 8 : z, pitch: 0, bearing: 0, duration: 900 }); }
  }
  if (!flights.allowed()) return;
  const text = (v.q || '').trim(), key = text.toUpperCase().replace(/[^A-Z0-9]/g, ''), here = me?.coord, c = searchCentre(), at = here && distance(here, [c.lng, c.lat]) < 400e3 ? here : [c.lng, c.lat];
  const name = p => flights.airlineOf(lines, p.call);
  const row = ({ p, d }) => `<button class="row" data-act="flight" data-i="${ref(p)}">${badge('plane', p.alarm ? '#d5383d' : '#4b43c8')}<div><b>${esc(planeName(p))}</b><small>${esc([name(p), heightText(p)].filter(Boolean).join(' · '))}</small></div><span class="end">${at === here ? `${fmtDist(d)} ${compass(bearing(at, p.coord))}` : ''}</span></button>`;
  const all = [...sky.planes.values()].filter(p => (key ? (planeName(p) + ' ' + (p.reg || '') + ' ' + (name(p) || '')).toUpperCase().replace(/[^A-Z0-9 ]/g, '').includes(key) : true)).map(p => ({ p, d: distance(at, p.coord) })).sort((a, b) => a.p.ground - b.p.ground || a.d - b.d);
  const look = !key || key.length < 3 || (all.length && !/\d/.test(key)) ? '' : v.finding ? '<p class="note" role="status">Looking everywhere…</p>' : v.found?.length === 0 ? all.length ? '' : `<div class="empty"><b>Nothing in the air called “${esc(text)}”</b>It may not have taken off yet or may have landed, or no volunteer receiver can hear it. Many airlines also use a different code in the air from the one on your ticket.</div>` : v.found === false ? '<p class="note">That search didn’t work. Check your connection and try again.</p>' : `<button class="link" data-act="findflight">Look everywhere for “${esc(text)}”</button>`;
  const none = key ? '' : sky.loaded && !sky.note ? '<div class="empty"><b>No planes here right now</b>None that a volunteer receiver can hear, anyway. Try zooming out.</div>' : sky.note ? '' : spinner;
  body.innerHTML = look + (sky.note ? `<p class="note" role="status" style="margin:0 0 10px">${esc(sky.note)}</p>` : '') + (all.length ? `${key ? '' : `<h2 style="margin-top:4px">${all.length} nearby, closest to ${at === here ? 'you' : 'the middle'} first</h2>`}<div class="list">${all.slice(0, 40).map(row).join('')}</div>` : none)
    + '<p class="note">From planes’ own radio signals, picked up by adsb.lol volunteers. Between updates, Route moves each plane along at its last known speed and direction. Some aircraft can’t be seen, and this isn’t for flying or safety.</p>';
}
async function findFlight(v) {
  if (v.finding || (v.q || '').trim().length < 3) return; v.finding = true; v.found = null; rerender('flights');
  const asked = v.q;
  try { v.found = await flights.find(asked); } catch (e) { v.found = false; if (e.status === 429) toast('Today’s free flight lookups are used up.'); }
  v.finding = false; if (v.q !== asked) v.found = null;
  if (view() !== v) return;
  if (v.found?.length) { for (const p of v.found) sky.planes.set(p.hex, p); if (v.found.length === 1) return openFlight(v.found[0]); }
  rerender('flights');
}
function openFlight(p) {
  const fresh = { hex: p.hex, plane: p, follow: true, trail: undefined, line: undefined, leg: null, moving: 0, height: 'half' };
  if (view().name === 'flight') { if (view().hex === p.hex) return; Object.assign(view(), fresh); show(); } else go('flight', fresh);
}
function fitLeg(v) { v.leg = v.line ? flights.legOf(v.line, v.plane) : null; drawFlown(v); }
function drawFlown(v) {
  const f = (coordinates, ahead) => ({ type: 'Feature', properties: { ahead }, geometry: { type: ahead ? 'LineString' : 'MultiLineString', coordinates } }), at = v && v.plane.coord;
  flownData = { type: 'FeatureCollection', features: v ? [...(v.trail?.parts.length ? [f(v.trail.parts, false)] : []), ...(v.leg && !v.plane.ground && v.leg.togo > 3000 ? [f(flights.arc(at, v.leg.to.coord), true)] : [])] : [] };
  map.getSource('flown')?.setData(flownData);
}
function flightView(v, again) {
  const p = v.plane, line = flights.airlineOf(lines, p.call), stale = Date.now() - p.at > 60e3;
  if (!again) {
    followPlane(v, true); drawFlown(v);
    const load = (k, job) => job.then(x => { if (v.hex === p.hex) v[k] = x; }, () => { if (v.hex === p.hex) v[k] = null; }).then(() => { if (view() === v && v.hex === p.hex) { fitLeg(v); rerender('flight'); } });
    if (v.line === undefined) load('line', flights.routeOf(p).then(x => x || false)); if (v.trail === undefined) load('trail', flights.trailOf(p).then(x => x || false));
  }
  head.innerHTML = titleBar(planeName(p), [line, heightText(p)].filter(Boolean).join(' · '));
  const fact = (ic, main, sub) => `<div class="row wrap">${icon(ic, 20)}<div><b>${esc(main)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div></div>`, l = v.leg, t = v.trail;
  const leg = v.line === undefined ? spinner : l ? `<div class="list leg"><b>${esc(l.from.code)}</b>${icon('plane', 24)}<b>${esc(l.to.code)}</b><small>${esc(l.from.city || l.from.name)}</small><small>${esc(l.to.city || l.to.name)}</small><div class="meter"><i style="width:${Math.round(l.done / (l.done + l.togo) * 100)}%"></i></div><p>${fmtDist(l.togo)} to go in a straight line. This is where flight ${esc(p.call)} usually goes, from a list kept by volunteers, so check with the airline.</p></div>`
    : `<p class="note" style="margin-top:0">${v.line === null ? 'Where it’s going didn’t load.' : v.line ? 'The route listed for this callsign doesn’t match where the plane is, so it isn’t shown.' : 'Route doesn’t know where this one is going. Planes don’t broadcast it.'}</p>`;
  body.innerHTML = `${p.alarm ? `<p class="note" style="margin:0 0 10px;color:var(--red)"><b>Sending emergency code ${p.alarm}.</b> These are sometimes set by mistake or for a drill.</p>` : ''}
    <div class="actions"><button class="act main" data-act="follow" aria-pressed="${v.follow}">${icon(v.follow ? 'locate-fixed' : 'locate')}${v.follow ? 'Following' : 'Follow'}</button>${l ? `<button class="act" data-act="airport">${icon('corner-up-right')}Go to ${esc(l.to.code)}</button>` : ''}</div>
    ${leg}
    <h2>Details</h2><div class="list">
      ${fact('mountain', heightText(p), p.climb && Math.abs(p.climb) > 250 ? `${Math.abs(p.climb).toLocaleString()} ft a minute` : 'Height')}
      ${p.speed != null ? fact('gauge', `${api.toSpeed(p.speed)} ${settings.units === 'mi' ? 'mph' : 'km/h'}`, 'Speed over the ground') : ''}
      ${p.track != null ? fact('compass', `Heading ${compass(p.track)}`, from() ? `${fmtDist(distance(from(), p.coord))} ${compass(bearing(from(), p.coord))} of you` : '') : ''}
      ${p.type || t?.model ? fact('plane', t?.model || p.type, ['Aircraft', t?.built && `built ${t.built}`].filter(Boolean).join(', ')) : ''}
      ${p.reg ? fact('ticket', p.reg, 'Registration') : ''}
      ${t?.seen && !p.ground ? fact('clock', `Took off around ${hourText(new Date(t.seen))}`, 'When it was last heard on the ground, in your time') : ''}
      ${fact('radio', `${stale ? 'Lost its signal. Last heard' : 'Heard'} at ${new Date(p.at).toLocaleTimeString()}`, p.network ? 'Position worked out by several receivers together' : 'Position sent by the plane')}
    </div>
    ${sky.note && /lookups|load/.test(sky.note) ? `<p class="note" role="status">${esc(sky.note)}</p>` : ''}
    <p class="note">${t?.parts?.length ? 'The solid line is the path it has flown, with gaps where nobody heard it. ' : t === null ? 'The path flown didn’t load. ' : ''}${l ? 'The dashed line is the shortest way to its usual airport, not its real flight plan. ' : ''}From adsb.lol volunteers. Not for flying or safety.</p>`;
}

/* ---------- photos, reviews, traffic ---------- */
const photoRef = (list, i) => `data-act="photo" data-i="${ref({ list, i })}"`;
function photoStrip(title, list, none) {
  if (list === undefined) return `<h2>${title}</h2><div class="photos skel"><i></i><i></i><i></i></div>`;
  if (list === null) return `<h2>${title}</h2><p class="note" style="margin-top:0">These didn’t load. <button class="link" data-act="media">Try again</button></p>`;
  if (!list.length) return none ? `<h2>${title}</h2><p class="note" style="margin-top:0">${none}</p>` : '';
  return `<h2>${title}</h2><div class="photos">${list.map((x, i) => `<button ${photoRef(list, i)} aria-label="${esc(x.title || 'Street photo')}, by ${esc(x.by)}"><img src="${esc(x.thumb)}" alt="" loading="lazy"></button>`).join('')}</div>`;
}
const stars = n => `<span class="stars" role="img" aria-label="${n.toFixed(1)} out of 5" style="--s:${n / 5 * 100}%">★★★★★</span>`;
function reviewBlock(v) {
  if (v.place.dropped || !v.reviews) return '';
  if (!v.reviews.length) return '<h2>Reviews</h2><p class="note" style="margin-top:0">No open reviews for this place yet.</p>';
  const avg = v.reviews.reduce((s, r) => s + r.stars, 0) / v.reviews.length;
  return `<h2>Reviews</h2><div class="list"><div class="row"><div><b>${stars(avg)} ${avg.toFixed(1)}</b><small>${v.reviews.length} review${v.reviews.length > 1 ? 's' : ''} on Mangrove, an open review site</small></div></div>${v.reviews.slice(0, 8).map(r => `<div class="row wrap"><div><b>${stars(r.stars)}</b>${r.text ? `<small>${esc(r.text)}</small>` : ''}<small>${esc(r.by)}, ${r.at.toLocaleDateString()}</small></div></div>`).join('')}</div>`;
}
async function loadMedia(v) {
  const t = token, c = v.place.coord, put = (k, job) => job.then(x => { v[k] = x; }, () => { v[k] = null; }).then(() => { if (t === token) rerender('place'); });
  v.street = v.photos = undefined;
  put('street', api.streetPhotos(c)); put('photos', api.nearbyPhotos(c));
  if (!v.place.dropped) put('reviews', api.reviews(v.place));
}
function openPhoto({ list, i }) {
  const el = $('dialog'), x = list[i]; el.classList.add('photo');
  el.innerHTML = `<img src="${esc(x.full)}" alt="${esc(x.title || 'Street photo')}"><div class="bar"><button class="round" data-go="-1" aria-label="Previous photo" ${i ? '' : 'disabled'}>${icon('arrow-left', 19)}</button><p>${x.title ? `<b>${esc(x.title)}</b>` : ''}${x.date ? new Date(x.date).toLocaleDateString([], { year: 'numeric', month: 'short' }).replace('Invalid Date', '') + ' · ' : ''}${x.meters != null ? fmtDist(x.meters) + ' from here · ' : ''}${esc(x.by)} · ${esc(x.licence)} · ${x.page ? `<a href="${esc(x.page)}" target="_blank" rel="noopener noreferrer">${x.from}</a>` : x.from}</p><button class="round" data-go="1" aria-label="Next photo" ${i < list.length - 1 ? '' : 'disabled'}>${icon('chevron-right', 19)}</button><button class="round" data-x aria-label="Close">${icon('x', 19)}</button></div>`;
  el.querySelectorAll('[data-go]').forEach(b => { b.onclick = () => openPhoto({ list, i: i + +b.dataset.go }); });
  el.querySelector('[data-x]').onclick = () => el.close();
  if (!el.open) el.showModal();
}
$('dialog').addEventListener('close', () => $('dialog').classList.remove('photo'));

/** Adds predictions to every route, then puts the one expected to be quickest first. */
async function addTraffic(v, key) {
  if (v.mode !== 'drive' || v.routes[0].offline) return;
  v.traffic = 'loading'; const t = token;
  try {
    for (const r of v.routes) { await traffic.prepare(r); if (v.key !== key) return; }
    v.known = Math.min(...v.routes.map(r => r.known)); // with nothing measured on a route, comparing them would be unfair
    if (v.known < 0.1) v.traffic = null; else { v.traffic = 'ready'; forecast(v); }
  } catch { if (v.key !== key) return; v.traffic = 'failed'; }
  if (t === token && view() === v) rerender('directions');
}
function forecast(v) {
  const at = v.leave || new Date();
  v.routes.forEach(r => { r.forecast = traffic.predict(r, at); });
  const chosen = v.picked && v.routes[v.sel];
  if (v.known >= 0.5) v.routes.sort((a, b) => a.forecast.seconds - b.forecast.seconds); // only reorder when each one has mostly been measured
  v.sel = chosen ? v.routes.indexOf(chosen) : 0;
  v.ahead = traffic.dayAhead(v.routes[v.sel]);
}
const hourText = d => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function leaveChart(v) {
  if (v.traffic === 'loading') return '<h2>When to leave</h2><div class="bars skel"><i></i></div>';
  if (v.traffic === 'failed') return '<p class="note">Traffic prediction didn’t load, so times use usual road speeds.</p>';
  if (v.traffic !== 'ready') return '';
  const a = v.ahead, max = Math.max(...a.map(x => x.seconds)), sel = v.leave ? a.findIndex(x => +x.at === +v.leave) : 0, cur = a[Math.max(0, sel)];
  const best = a.reduce((m, x) => (x.seconds < m.seconds ? x : m)), save = cur.seconds - best.seconds;
  return `<h2>When to leave</h2><div class="list leave"><p><b>${sel > 0 ? 'Leave ' + hourText(cur.at) : 'Leave now'}: ${fmtTime(cur.seconds)}</b><small>${save >= 120 ? `Quickest is ${hourText(best.at)}, about ${fmtTime(save)} less` : 'About as quick as it gets in the next 24 hours'}</small></p>
    <div class="bars" role="group" aria-label="Predicted drive time by departure hour">${a.map((x, i) => `<button data-act="leave" data-n="${i}" aria-pressed="${i === Math.max(0, sel)}" aria-label="${i ? hourText(x.at) : 'Now'}, ${fmtTime(x.seconds)}" title="${i ? hourText(x.at) : 'Now'}: ${fmtTime(x.seconds)}"><i style="height:${Math.round(x.seconds / max * 100)}%"></i></button>`).join('')}</div>
    <div class="ticks" aria-hidden="true">${[0, 6, 12, 18].map(i => `<span>${i ? a[i].at.toLocaleTimeString([], { hour: 'numeric' }) : 'Now'}</span>`).join('')}</div></div>`;
}

/* ---------- place + route loading ---------- */
function openPlace(p) { if (!p.dropped) remember(p); go('place', { place: { ...p, label: undefined } }); }
async function enrich(v) {
  const p = v.place, t = token; v.loading = !p.dropped; v.error = false;
  if (v.loading) rerender('place');
  try {
    if (!p.dropped) {
      const d = p.tags ? null : p.osm ? await api.details(p.osm) : await api.identify(p.name, p.coord);
      if (d) Object.assign(p, { tags: d.tags, osm: d.osm, address: p.address || d.address, kind: p.kind || d.kind });
      p.tags ||= {};
      if (p.tags.wikipedia || p.tags.wikidata) v.wiki = await api.wiki(p.tags).catch(() => null);
    }
    if (!p.address) p.near = (await api.reverse(p.coord).catch(() => null))?.address;
    v.loaded = true;
  } catch { v.error = true; v.retry = () => enrich(v); }
  v.loading = false;
  if (t === token) rerender('place');
}
async function openDirections(to, mode = store.get('mode', 'drive'), more = {}) {
  if (mode === 'transit' && !transit.ON) mode = 'drive';
  const v = { to, mode, from: me && { me: true, name: 'My location', coord: me.coord }, ...more };
  if (!v.from) await locate().then(m => { v.from = { me: true, name: 'My location', coord: m.coord }; }).catch(e => toast(e.message));
  go('directions', v);
}
async function getRoutes(v) {
  const t = token, key = v.key = {};
  if (v.from.me && me) v.from.coord = me.coord;
  try {
    const r = await api.route(v.from.coord, v.to.coord, v.mode, settings);
    if (v.key !== key) return;
    v.routes = r; v.sel = 0; v.picked = false; v.traffic = null; addTraffic(v, key);
  } catch (e) {
    if (v.key !== key) return;
    v.error = e.code === 'outside' ? 'No connection, and this trip isn’t inside one saved map' : e.code === 'turns' ? 'No connection, and this area was saved without its turn rules' : e.code === 442 ? 'No route found between these places' : e.code === 154 ? 'That’s too far for this travel mode' : e.code === 171 ? 'There’s no road close enough to one of these places' : 'Directions didn’t load';
    v.retry = () => { v.error = null; show(); };
  }
  if (t === token && view() === v) { items = []; clearPins(); VIEWS.directions(v); }
}
/* ---------- home, work and calendar ---------- */
// Plans are worked out while the home panel is open, then kept for five minutes. Trip times are kept for half an hour.
const day = { list: [], at: 0, busy: false, id: 0, trips: new Map() };
const plansChanged = () => { day.at = 0; day.id++; day.busy = false; day.list = []; };
const planMode = () => { const m = store.get('mode', 'drive'); return m === 'transit' ? 'drive' : m; };
const calendarOn = () => plans.prefs().calendar && plans.calendarState() === 'on';
function planned() {
  const p = plans.prefs(), work = store.get('work', null), at = work && plans.nextWork(p), list = at ? [{ kind: 'work', title: 'Work', target: at, place: work }] : [];
  if (calendarOn()) try { list.push(...plans.readEvents(JSON.parse(RouteNative.events(24))).map(e => ({ kind: 'event', ...e }))); } catch { /* the calendar didn't answer */ }
  return list.sort((a, b) => a.target - b.target).slice(0, 3);
}
async function placeOf(text) {
  const kept = store.get('eventPlaces', {}); if (kept[text]) return kept[text];
  const at = me?.coord || store.get('home', null)?.coord, near = at && { lat: at[1], lng: at[0], zoom: 12 };
  const p = await plans.findPlace(text, async t => (await api.search(t, near, undefined, true)).list);
  if (p) store.set('eventPlaces', Object.fromEntries([[text, slim(p)], ...Object.entries(kept)].slice(0, 30)));
  return p;
}
/** How long a trip takes for any departure, with the usual traffic where it has been measured. */
async function tripTime(from, to, mode) {
  const k = [from.map(x => x.toFixed(3)), to.map(x => x.toFixed(4)), mode, settings.useTolls, settings.useHighways, settings.useFerries].join(), had = day.trips.get(k);
  if (had && Date.now() - had.at < 18e5) return had;
  const [r] = await api.route(from, to, mode, settings); // asked just as the directions panel does, so both give the same time
  if (mode === 'drive' && !r.offline) await traffic.prepare(r).catch(() => {});
  const known = r.known >= 0.1, t = { at: Date.now(), known, seconds: known ? d => traffic.predict(r, d).seconds : () => r.seconds };
  day.trips.set(k, t); if (day.trips.size > 12) day.trips.delete(day.trips.keys().next().value); return t;
}
async function loadPlans() {
  if (day.busy || nav || document.hidden || Date.now() - day.at < 3e5) return;
  const id = day.id, list = planned(), had = new Map(day.list.map(x => [x.target + x.title + (x.text || ''), x])), home = store.get('home', null);
  day.at = Date.now(); if (!list.length) { if (day.list.length) { day.list = []; rerender('home'); } return; }
  day.busy = true; day.list = list.map(x => had.get(x.target + x.title + (x.text || '')) || { ...x, state: 'wait' });
  const next = []; if (view().name === 'home' && !view().q) setTimeout(() => rerender('home'));
  for (const x of list) {
    try {
      x.place ||= await placeOf(x.text); x.start = plans.startFor(x.target, me?.coord, home); x.mode = planMode();
      x.state = !x.place ? 'lost' : !x.start ? 'where' : plans.there(x.start, x.place) ? 'there' : 'ok';
      if (x.state === 'ok') x.trip = await tripTime(x.start.coord, x.place.coord, x.mode);
    } catch (e) { x.state = e.code === 442 || e.code === 154 || e.code === 171 ? 'noway' : 'failed'; }
    if (id !== day.id) return; next.push(x);
  }
  day.busy = false; await untouched(); if (id !== day.id) return;
  day.list = next.filter(x => !(x.kind === 'work' && x.state === 'there')); if (!view().q) rerender('home');
}
const dayName = ms => (new Date(ms).toDateString() === new Date().toDateString() ? '' : ' tomorrow');
const fullName = p => (!p.address ? p.name : p.address.includes(p.name) ? p.address : p.name + ', ' + p.address);
const MODES = { drive: 'drive', walk: 'walk', bike: 'cycle' };
function leaving(secondsAt, target) {
  const leave = plans.leaveBy(secondsAt, target, plans.prefs().early), now = Date.now(), late = leave < now - 60000, at = late ? now : leave, secs = secondsAt(new Date(at));
  return { late, leave, secs, arrive: at + secs * 1000 };
}
function comingUp() {
  const list = day.list.filter(x => x.target > Date.now()); if (!list.length) return '';
  const row = x => {
    const due = `${hourText(new Date(x.target))}${dayName(x.target)}`, spot = x.kind === 'event' && x.place ? ' to ' + fullName(x.place) : '';
    const l = x.trip && leaving(x.trip.seconds, x.target);
    const text = l ? `${fmtTime(l.secs)} ${MODES[x.mode]} from ${x.start.name}${spot}` : { wait: 'Working out when to leave…', lost: `Couldn’t find “${x.text}” on the map. Tap to search for it.`, where: watchId != null ? 'Finding where you are…' : 'Turn on location to see when to leave', there: 'You’re already there', noway: `No way to ${MODES[x.mode] || 'get'} there was found`, failed: 'The time to leave didn’t load' }[x.state] || '';
    return `<button class="row wrap" data-act="${x.state === 'wait' ? 'planwait' : x.state === 'failed' ? 'planretry' : 'plan'}" data-i="${ref(x)}">${badge(x.kind === 'work' ? 'briefcase' : 'calendar', '#0a6cf0')}<div><b>${esc(x.title)}</b><small>${due}${l?.late ? `. You’d get there around ${hourText(new Date(l.arrive))}` : ''}</small><small>${esc(text)}</small></div>${l ? `<span class="end by${l.late ? ' now' : ''}">${l.late ? 'Leave<b>Now</b>' : `Leave by<b>${hourText(new Date(l.leave))}</b>`}</span>` : ''}</button>`;
  };
  const known = list.some(x => x.trip?.known);
  return `<div class="head"><h2>Coming up</h2><button class="link" data-act="plans">Edit</button></div><div class="list">${list.map(row).join('')}</div>${list.some(x => x.trip) ? `<p class="note">${known ? 'Uses traffic that’s usual for that time, where it’s been measured.' : 'Uses usual road speeds.'} Today’s jams aren’t included.</p>` : ''}`;
}
setInterval(() => { const v = view(); if (v.name === 'home' && !v.q && !nav && !document.hidden && !touching && (day.list.length || calendarOn())) rerender('home'); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !nav && calendarOn()) { day.at = 0; if (!view().q) rerender('home'); } }); // the calendar may have changed meanwhile
/** On the directions panel, when they came from a plan. */
function byCard(v) {
  if (!v.by || v.by.target < Date.now()) return '';
  const r = v.routes[v.sel], l = leaving(r.forecast && r.pieces ? d => traffic.predict(r, d).seconds : () => r.seconds, v.by.target), t = hourText(new Date(v.by.target)) + dayName(v.by.target);
  return `<h2>${esc(v.by.title)}, ${t}</h2><div class="list"><div class="row wrap">${badge('clock', l.late ? '#d5383d' : '#1d8a4a')}<div><b>${l.late ? 'Leave now' : 'Leave by ' + hourText(new Date(l.leave)) + dayName(l.leave)}</b><small>${l.late ? `You’d get there around ${hourText(new Date(l.arrive))}` : `Takes about ${fmtTime(l.secs)} then, getting there around ${hourText(new Date(l.arrive))}`}</small></div></div></div>`;
}
function plansView(v, again) {
  if (!again) head.innerHTML = titleBar('Home, Work and calendar', 'So Route can say when to leave');
  const p = plans.prefs(), cal = plans.calendarState(), spot = (key, label, ic) => { const s = store.get(key, null); return `<div class="row-wrap"><button class="row wrap" data-act="set" data-key="${key}">${badge(ic, '#0a6cf0')}<div><b>${label}</b><small>${s ? esc(fullName(s)) : 'Set address'}</small></div></button>${s ? `<button class="del" data-act="dropspot" data-key="${key}" aria-label="Remove ${label}">${icon('trash-2', 18)}</button>` : ''}</div>`; };
  const names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  body.innerHTML = `<div class="list">${spot('home', 'Home', 'house')}${spot('work', 'Work', 'briefcase')}</div>
    <h2>When you start work</h2>${store.get('work', null) ? `<input class="time" id="workat" type="time" aria-label="Start time" value="${esc(p.workAt)}" style="margin-top:0"><div class="seg days" role="group" aria-label="Days you work" style="margin-top:8px">${names.map((n, i) => `<button data-act="day" data-n="${i}" aria-label="${n}" aria-pressed="${p.days.includes(i)}">${n[0]}</button>`).join('')}</div>` : '<p class="note" style="margin-top:0">Set your work address first.</p>'}
    <h2>Aim to get there</h2><div class="seg" role="group" aria-label="Aim to get there">${[0, 5, 10, 15].map(n => `<button data-act="early" data-n="${n}" aria-pressed="${p.early === n}">${n ? n + ' min early' : 'On time'}</button>`).join('')}</div>
    <h2>Calendar</h2>${cal === 'none' ? '<p class="note" style="margin-top:0">Reading your calendar needs the Route app on Android.</p>' : cal === 'old' ? `<div class="list"><div class="row wrap"><div><b>This needs the newer Route app</b><small>Install it again from Route’s website and your saved places stay.${siteLink()}</small></div></div></div>` : `<div class="list"><button class="row" role="switch" aria-checked="${calendarOn()}" data-act="calendar"><div>Show events from my calendar</div><span class="switch"></span></button></div>`}
    <p class="note">Route looks at events in the next 24 hours that have a time and a place. Your calendar stays on your phone. Only the place is sent, to the map services that find it and work out the way. Trips for tomorrow are timed from Home.</p>`;
  const t = $('workat'); if (t) t.onchange = () => { plans.savePrefs({ workAt: t.value }); plansChanged(); };
}
window.onRouteCalendar = ok => {
  if (ok) { plans.savePrefs({ calendar: true }); plansChanged(); } else toast('Calendar is blocked. Allow it for Route in your phone’s app settings.');
  rerender('plans');
};
/* ---------- public transport ---------- */
const chip = l => `<span class="line" style="background:${l.bg};color:${l.ink}">${icon(l.icon, 15)}${esc(l.line)}</span>`;
const tracked = (live, late) => (!live ? 'Timetable' : late > 0 ? `Live, ${late} min late` : late < 0 ? `Live, ${-late} min early` : 'Live, on time');
const TRANSIT_NOTE = 'From operators’ own timetables, through <a href="https://transitous.org/sources/" target="_blank" rel="noopener">Transitous</a>. “Live” means the service is being tracked. “Timetable” means it isn’t, so delays and cancellations won’t show.';
const needsApp = () => `<div class="empty"><b>This needs the newer Route app</b>Install it again from Route’s website to see buses and trains. Your saved places stay.${siteLink()}</div>`;
const dayOf = (ms, tz) => { try { return new Date(ms).toLocaleDateString([], { weekday: 'short', timeZone: tz || undefined }); } catch { return ''; } };
const dayTag = (ms, tz) => (dayOf(ms, tz) === dayOf(Date.now(), tz) && ms - Date.now() < 864e5 ? '' : dayOf(ms, tz) + ' ');
const inputTime = ms => { const d = new Date(ms); return new Date(ms - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
function transitView(v, again, draw) {
  if (!transit.allowed()) return draw(needsApp());
  v.when ||= 'now';
  const top = `<div class="seg when" role="group" aria-label="When">${[['now', 'Leave now'], ['leave', 'Leave at'], ['arrive', 'Arrive by']].map(([k, l]) => `<button data-act="when" data-val="${k}" aria-pressed="${v.when === k}">${l}</button>`).join('')}</div>${v.when === 'now' ? '' : `<input class="time" id="when" type="datetime-local" aria-label="${v.when === 'arrive' ? 'Arrive by' : 'Leave at'}" value="${inputTime(v.time)}">`}`;
  const put = html => { draw(top + html); const t = $('when'); if (t) t.onchange = () => { const ms = new Date(t.value).getTime(); if (ms) { v.time = ms; refreshRoutes(v); } }; };
  if (v.error) return put(`<div class="empty"><b>${esc(v.error)}</b><button data-act="retry">Try again</button></div>`);
  if (!v.trips) { put(spinner); return getTrips(v); }
  const walk = v.walk ? `<button class="link" data-act="walkinstead">Or walk it in ${fmtTime(v.walk)}</button>` : '';
  if (!v.trips.length) { drawJourney(null); return put(`<div class="empty"><b>No public transport found</b>Nothing in the timetables runs between these places around then, or this area isn’t covered yet.</div>${walk}`); }
  put(`<h2>Journeys</h2><div class="list${again ? '' : ' fresh'}">${v.trips.map((t, i) => { const a = t.legs[0], z = t.legs[t.legs.length - 1], r = t.rides[0], n = t.rides.length - 1;
    return `<div class="opt ${i === v.sel ? 'on' : ''}"><button data-act="trip" data-n="${i}" aria-pressed="${i === v.sel}"><b>${fmtTime(t.seconds)}</b><span class="lines">${t.rides.map(chip).join(icon('chevron-right', 14))}</span><small>${dayTag(t.start, r.from.tz)}${transit.clock(t.start, r.from.tz)} to ${transit.clock(t.end, t.rides[n].to.tz)} · ${n ? `${n} change${n > 1 ? 's' : ''}` : 'Direct'}${t.walk >= 60 ? ` · ${fmtTime(t.walk)} walk` : ''}<br>${transit.clock(r.start, r.from.tz)} from ${esc(r.from.name)} · ${tracked(r.live, r.lateStart)}</small></button>${i === v.sel ? '<button class="go" data-act="journey">Steps</button>' : ''}</div>`; }).join('')}</div>
    ${v.more ? `<button class="link" data-act="later" ${v.loadingMore ? 'disabled' : ''}>${v.loadingMore ? 'Loading…' : 'Later journeys'}</button>` : ''} ${walk}<p class="note">${TRANSIT_NOTE}</p>`);
  drawJourney(v.trips[v.sel]);
  if (!again) { pin(v.to.coord); if (!v.from.me) pin(v.from.coord, { color: '#0a6cf0' }); fit(v.trips[v.sel].legs.flatMap(l => l.coords)); }
}
async function getTrips(v) {
  const t = token, key = v.key = {}; if (v.from.me && me) v.from.coord = me.coord;
  try {
    const r = await transit.plan(v.from.coord, v.to.coord, { when: v.when === 'now' ? Date.now() : v.time, arriveBy: v.when === 'arrive' }); if (v.key !== key) return;
    v.trips = r.trips; v.more = r.more; v.walk = r.walk; v.sel = 0;
  } catch (e) {
    if (v.key !== key) return;
    v.error = navigator.onLine === false ? 'Bus and train times need a connection' : e.status === 429 ? 'The timetable service is busy. Try again in a minute' : 'Bus and train times didn’t load'; v.retry = () => { v.error = null; show(); };
  }
  if (t === token && view() === v) { items = []; clearPins(); VIEWS.directions(v); }
}
async function moreTrips(v) {
  if (v.loadingMore) return; const key = v.key; v.loadingMore = true; rerender('directions');
  try { const r = await transit.plan(v.from.coord, v.to.coord, { when: v.when === 'now' ? Date.now() : v.time, arriveBy: v.when === 'arrive', cursor: v.more }); if (v.key === key) { const had = new Set(v.trips.map(x => x.start + '|' + x.end)); v.trips.push(...r.trips.filter(x => !had.has(x.start + '|' + x.end))); v.more = r.more; } }
  catch { toast('Later journeys didn’t load'); }
  v.loadingMore = false; if (view() === v) rerender('directions');
}
function journeyView(v, again) {
  const t = v.trip, last = t.rides[t.rides.length - 1], name = (n, l) => esc(n === 'START' ? v.from.name : n === 'END' ? v.to.name : n);
  if (!again) head.innerHTML = titleBar('To ' + v.to.name, `${fmtTime(t.seconds)} · ${transit.clock(t.start, t.rides[0].from.tz)} to ${transit.clock(t.end, last.to.tz)}`);
  body.innerHTML = `<div class="list trip">${t.legs.map((l, i) => {
    if (!l.ride) return `<button class="row wrap" data-act="walkto" data-i="${ref(l)}"><span class="when">${transit.clock(l.start, l.from.tz || l.to.tz)}</span>${icon('footprints', 22)}<div><b>Walk to ${name(l.to.name)}</b><small>${fmtTime((l.end - l.start) / 1000)}${l.meters ? ' · ' + fmtDist(l.meters) : ''}${l.to.track ? ' · Platform ' + esc(l.to.track) : ''}</small></div><span class="end">${icon('chevron-right', 18)}</span></button>`;
    const n = l.stops.length, open = v.open === i;
    return `<div class="row wrap ride" style="--c:${l.bg}"><span class="when">${transit.clock(l.start, l.from.tz)}</span><i class="bar"></i><div><b>${name(l.from.name)}</b>${l.from.track ? `<small>${l.label === 'Bus' ? 'Stand' : 'Platform'} ${esc(l.from.track)}</small>` : ''}<p>${chip(l)}${l.headsign ? ` towards ${esc(l.headsign)}` : ''}</p><small>${[l.agency !== l.line && esc(l.agency), tracked(l.live, l.lateStart)].filter(Boolean).join(' · ')}</small>${l.alerts.map(a => `<small class="warn">${icon('triangle-alert', 15)} ${esc(a)}</small>`).join('')}
      ${n ? `<button class="link" data-act="stops" data-n="${i}" aria-expanded="${open}">${open ? 'Hide stops' : `${n + 1} stops, ${fmtTime((l.end - l.start) / 1000)}`}</button>${open ? `<ol>${l.stops.map(s => `<li><span>${s.at ? transit.clock(s.at, s.tz) : ''}</span>${esc(s.name)}${s.cancelled ? ' (not stopping)' : ''}</li>`).join('')}</ol>` : ''}` : `<small>Next stop, ${fmtTime((l.end - l.start) / 1000)}</small>`}
      <b>Get off at ${name(l.to.name)}</b><small>${transit.clock(l.end, l.to.tz)}${l.lateEnd > 0 ? `, ${l.lateEnd} min late` : ''}${l.to.track ? ' · Platform ' + esc(l.to.track) : ''}</small></div></div>`;
  }).join('')}<div class="row"><span class="when">${transit.clock(t.end, last.to.tz)}</span>${icon('flag', 22)}<div><b>Arrive at ${esc(v.to.name)}</b></div></div></div><p class="note">${TRANSIT_NOTE}</p>`;
  if (!again) { drawJourney(t); pin(v.to.coord); fit(t.legs.flatMap(l => l.coords)); }
}
let boardT;
const stopKind = p => { const g = placeLook(p); return TRANSIT.find(k => POI_GROUPS[k] === g); };
/** Next departures, on the page of any stop or station. Asked for again each minute while it's open. */
async function loadBoard(v) {
  const kind = stopKind(v.place); clearTimeout(boardT); if (!kind || !transit.ON || !transit.allowed()) return;
  const t = token; let list; try { list = document.hidden ? v.board : await transit.board(v.place.coord, kind); } catch { list = v.board?.filter(s => s.at > Date.now() - 30000) || null; }
  if (t !== token || view() !== v) return;
  await untouched(); if (t !== token) return;
  v.board = list; rerender('place'); boardT = setTimeout(loadBoard, 60000, v);
}
function boardBlock(v) {
  if (!transit.ON || !stopKind(v.place)) return ''; if (!transit.allowed()) return '<h2>Next departures</h2>' + needsApp();
  const l = v.board, soon = s => { const m = Math.floor((s.at - Date.now()) / 60000); return m < 1 ? 'Now' : m < 60 ? m + ' min' : dayTag(s.at, s.tz) + transit.clock(s.at, s.tz); };
  if (l === undefined) return '<h2>Next departures</h2>' + spinner;
  if (l === null) return '<h2>Next departures</h2><p class="note" style="margin-top:0">These didn’t load. <button class="link" data-act="board">Try again</button></p>';
  if (!l.length) return '<h2>Next departures</h2><p class="note" style="margin-top:0">Nothing in the timetables for this stop right now, or it isn’t covered yet.</p>';
  return `<h2>Next departures</h2><div class="list board">${l.map(s => `<div class="row wrap${s.cancelled ? ' off' : ''}">${chip(s)}<div><b>${esc(s.headsign || s.agency)}</b><small>${transit.clock(s.at, s.tz)}${s.track ? ` · ${s.icon === 'bus' ? 'Stand' : 'Platform'} ${esc(s.track)}` : ''} · ${s.cancelled ? 'Cancelled' : tracked(s.live, s.late)}</small></div><span class="end">${s.cancelled ? '' : soon(s)}</span></div>`).join('')}</div><p class="note">${TRANSIT_NOTE}</p>`;
}
/* ---------- offline maps ---------- */
const reaches = () => (settings.units === 'mi' ? [5, 10, 20].map(n => [n * 1609.344, n + ' miles']) : [10, 15, 30].map(n => [n * 1000, n + ' km']));
const megs = b => `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`;
const saveStep = j => ({ map: `Downloading the map, ${megs(j.bytes)} so far`, text: 'Downloading the lettering', roads: 'Getting search and directions ready' }[j.step]);
function offlineView(v, again) {
  v.size ??= 1; head.innerHTML = titleBar('Offline maps', 'For driving, walking and searching with no signal');
  const j = offline.job, list = offline.saved();
  const doing = j && saveStep(j);
  const add = !offline.allowed() ? `<div class="empty"><b>This needs the newer Route app</b>Install it again from Route’s website to save maps. Your saved places stay.${siteLink()}</div>`
    : j ? `<div class="list"><div class="row wrap"><div><b>${esc(j.name)}</b><small role="status">${doing}</small><div class="meter${j.step === 'map' ? '' : ' busy'}"><i style="width:${Math.round(Math.min(1, j.share) * 100)}%"></i></div></div></div></div><button class="link" data-act="stopsave">Stop</button>`
      : `<h2>Save the blue box on the map</h2><div class="seg" role="group" aria-label="Distance each way">${reaches().map(([, l], i) => `<button data-act="size" data-n="${i}" aria-pressed="${i === v.size}">${l}</button>`).join('')}</div><p class="note">Distance each way from the middle. Move the map to choose where. A download can be up to 50 MB, so big cities may cover less than this. Best done on Wi-Fi.</p><div class="actions" style="margin-top:12px"><button class="act main" data-act="savearea">${icon('download')}Download</button></div>`;
  body.innerHTML = `${j ? add : ''}${list.length ? `<h2>Saved</h2><div class="list">${list.map(a => `<div class="row-wrap"><button class="row wrap" data-act="showarea" data-i="${ref(a)}">${badge('map', '#1d8a4a')}<div><b>${esc(a.name)}</b><small>${fmtDist(a.reach)} each way · ${megs(a.bytes)} · saved ${new Date(a.at).toLocaleDateString([], { day: 'numeric', month: 'short' })}${a.turns ? '' : '<br>The turn rules didn’t download, so there are no driving directions. Update it to try again.'}</small></div></button>${j || !offline.allowed() ? '' : `<button class="del" data-act="renew" data-i="${ref(a)}" aria-label="Update ${esc(a.name)}">${icon('rotate-cw', 18)}</button>`}<button class="del" data-act="droparea" data-i="${ref(a)}" aria-label="Delete ${esc(a.name)}">${icon('trash-2', 18)}</button></div>`).join('')}</div>` : ''}${j ? '' : add}
    <p class="note">Saved maps give you the map, search by name, and directions inside each area, including one-way streets and banned turns. They don’t have satellite pictures, opening hours, photos, road reports, lanes or speed limits. Roads change, so update them now and then, and always follow the signs.</p>`;
  if (!again) { if (!list.length || !j) setTimeout(() => view() === v && showArea(true)); else showArea(); }
}
const siteLink = () => { try { const { site } = JSON.parse(RouteNative.updateState()); return site ? `<br><a href="${esc(site)}" target="_blank" rel="noopener">Open the website</a>` : ''; } catch { return ''; } };
const boxAround = ([lon, lat], m) => { const dy = m / 111320, dx = dy / Math.cos(lat * Math.PI / 180); return [lat - dy, lon - dx, lat + dy, lon + dx]; };
/** Draws the saved areas, and the box about to be saved, while the offline maps panel is open. */
function showArea(move) {
  const v = view(), on = v.name === 'offline', shape = ([s, w, n, e], pick) => ({ type: 'Feature', properties: { pick }, geometry: { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] } });
  let next = null;
  if (on && !offline.job && offline.allowed()) {
    const m = reaches()[v.size][0]; if (move) { const c = searchCentre(), at = map.getZoom() < 6 && me ? me.coord : [c.lng, c.lat]; v.at = at; } else { const o = offsetFor(sheetPad()), c = map.unproject([innerWidth / 2 + o[0], innerHeight / 2 + o[1]]); v.at = [c.lng, c.lat]; }
    next = boxAround(v.at, m);
    if (move) map.fitBounds([[next[1], next[0]], [next[3], next[2]]], { padding: sheetPad(), pitch: 0, bearing: 0, duration: 900 });
  }
  areaData = { type: 'FeatureCollection', features: on ? [...offline.saved().map(a => shape(a.box, false)), ...(next ? [shape(next, true)] : [])] : [] };
  map.getSource('areas')?.setData(areaData);
}
map.on('move', e => { if (view().name === 'offline' && e.originalEvent) showArea(); });
async function saveArea(old) {
  const v = view(), center = old?.center || v.at, reach = old?.asked || reaches()[v.size][0], first = !offline.saved().length;
  if (!center || offline.job) return; if (navigator.onLine === false) return toast('You need a connection to download a map.');
  const draw = j => { // only the numbers change, so the Stop button stays put under a finger
    const m = body.querySelector('.meter'); if (!m || view().name !== 'offline') return;
    m.parentElement.firstElementChild.textContent = j.name; m.previousElementSibling.textContent = saveStep(j); m.classList.toggle('busy', j.step !== 'map'); m.firstElementChild.style.width = Math.round(Math.min(1, j.share) * 100) + '%';
  };
  window.RouteNative?.keepAwake(true);
  try {
    const going = offline.save({ id: old?.id, name: old?.name || api.townAt(center).catch(() => null), center, reach }, draw); rerender('offline'); showArea();
    const a = await going; toast(a.reach < reach * 0.9 ? `${a.name} saved, ${fmtDist(a.reach)} each way. That’s the most one download can hold.` : `${a.name} saved`);
    if (first) applyStyle();
  } catch (e) { if (e.code !== 'cancelled') toast(/^(There|Another|This area)/.test(e.message) ? e.message : 'The download didn’t finish. Check your connection and free space.'); }
  if (!nav) window.RouteNative?.keepAwake(false);
  rerender('offline'); if (view().name === 'offline') showArea();
}
const refreshRoutes = v => { v.routes = v.trips = null; v.error = null; show(); };

/* ---------- actions ---------- */
const ACTIONS = {
  back, retry: () => view().retry?.(),
  open: (el, x) => openPlace(x),
  clear: () => { view().q = ''; $('q').value = ''; $('q').focus(); $('q').oninput(); },
  cat: el => { if (map.getZoom() < 8) return me ? (map.jumpTo({ center: me.coord, zoom: 13 }), go('results', { cat: el.dataset.cat })) : toast('Zoom in to a town, or turn on location first.'); go('results', { cat: el.dataset.cat }); },
  where: () => { const v = view(); v.here = !v.here; v.run(0, true); },
  locate: () => $('btn-locate').onclick(), // the home list refreshes once a fix arrives
  set: el => go('pick', { pick: el.dataset.key }, 'full'),
  clearrecents: () => { store.set('recents', []); rerender('home'); },
  pick: (el, x) => finishPick(slim(x)),
  pickme: () => locate().then(m => finishPick({ me: true, name: 'My location', coord: m.coord })).catch(e => toast(e.message)),
  directions: () => { const p = view().place; openDirections(slim(p), p.parked ? 'walk' : undefined); },
  car: () => { const p = store.get('parked', null); if (p) go('place', { place: { ...p, name: 'Where you parked', dropped: true, parked: true } }); },
  park: () => { if (park(me)) toast('Parking spot saved'); rerender('home'); },
  unpark: () => { parkUntil = 0; store.set('parked', null); drawCar(); back(); },
  offline: () => go('offline'),
  plans: () => go('plans'),
  plan: (el, x) => {
    if (!x.place) return go('home', { q: x.text }, 'full');
    openDirections(slim(x.place), x.mode || planMode(), { ...(x.start?.home ? { from: { ...slim(store.get('home', x.start)), name: 'Home', coord: x.start.coord } } : {}), by: { target: x.target, title: x.title }, when: 'arrive', time: x.target - plans.prefs().early * 60000 });
  },
  dropspot: el => { store.set(el.dataset.key, null); plansChanged(); rerender('plans'); },
  day: el => { const n = +el.dataset.n, d = plans.prefs().days; plans.savePrefs({ days: d.includes(n) ? d.filter(x => x !== n) : [...d, n] }); plansChanged(); rerender('plans'); },
  early: el => { plans.savePrefs({ early: +el.dataset.n }); plansChanged(); rerender('plans'); },
  calendar: () => {
    if (plans.prefs().calendar && plans.calendarState() === 'on') { plans.savePrefs({ calendar: false }); store.set('eventPlaces', {}); plansChanged(); return rerender('plans'); }
    if (plans.calendarState() === 'on') window.onRouteCalendar(true); else RouteNative.askCalendar();
  },
  planwait: () => {},
  planretry: () => { plansChanged(); rerender('home'); },
  flights: () => go('flights'),
  flight: (el, p) => openFlight(p),
  findflight: () => findFlight(view()),
  follow: () => { const v = view(); v.follow = !v.follow; if (v.follow) followPlane(v, true); rerender('flight'); },
  airport: () => { const to = view().leg?.to; if (to) go('home', { q: to.name }, 'full'); },
  size: el => { const v = view(); v.size = +el.dataset.n; rerender('offline'); showArea(true); },
  savearea: () => saveArea(),
  stopsave: () => { offline.cancel(); toast('Download stopped'); },
  renew: (el, a) => saveArea(a),
  droparea: (el, a) => ask(`Delete ${a.name}?`, 'This map won’t work without a connection any more. You can download it again later.', 'Delete', () => offline.remove(a.id).then(() => { if (!offline.saved().length) applyStyle(); rerender('offline'); showArea(); }).catch(e => toast(e.message))),
  showarea: (el, a) => { map.fitBounds([[a.box[1], a.box[0]], [a.box[3], a.box[2]]], { padding: sheetPad(), pitch: 0, bearing: 0, duration: 900 }); },
  checkupdate: () => { RouteNative.checkUpdate(); rerender('settings'); },
  restart: () => RouteNative.restart(),
  island: () => RouteNative.openIsland(),
  save: () => {
    const p = view().place, s = store.get('saved', []);
    store.set('saved', s.some(x => same(x, p)) ? s.filter(x => !same(x, p)) : [slim(p), ...s]); rerender('place');
  },
  trip: el => { const v = view(); v.sel = +el.dataset.n; rerender('directions'); },
  journey: () => { const v = view(); go('journey', { trip: v.trips[v.sel], from: v.from, to: v.to }); },
  later: () => moreTrips(view()),
  when: el => { const v = view(); v.when = el.dataset.val; if (v.when !== 'now') v.time ||= Date.now(); refreshRoutes(v); },
  walkinstead: () => ACTIONS.mode({ dataset: { mode: 'walk' } }),
  walkto: (el, l) => openDirections({ name: l.to.name === 'END' ? view().to.name : l.to.name, coord: l.to.coord }, 'walk'),
  stops: el => { const v = view(), i = +el.dataset.n; v.open = v.open === i ? null : i; rerender('journey'); },
  board: () => { const v = view(); v.board = undefined; loadBoard(v); rerender('place'); },
  mode: el => { const v = view(); v.mode = el.dataset.mode; store.set('mode', v.mode); refreshRoutes(v); },
  end: el => go('pick', { pick: el.dataset.end }, 'full'),
  swap: () => { const v = view(); if (!v.from) return; v.by = null; [v.from, v.to] = [v.to, v.from]; refreshRoutes(v); },
  sel: el => { const v = view(); v.sel = +el.dataset.n; v.picked = true; if (v.traffic === 'ready') v.ahead = traffic.dayAhead(v.routes[v.sel]); rerender('directions'); },
  leave: el => { const v = view(), i = +el.dataset.n; v.leave = i ? v.ahead[i].at : null; forecast(v); rerender('directions'); },
  photo: (el, x) => openPhoto(x),
  media: () => { loadMedia(view()); rerender('place'); },
  steps: () => { const v = view(); go('steps', { route: v.routes[v.sel], to: v.to }); },
  step: (el, c) => flyTo(c, 16.5),
  start: () => { const v = view(); startNav(v.routes[v.sel], v.to); },
  toggle: el => { const k = el.dataset.key; saveSettings({ [k]: !settings[k] }); if (k === 'transitSigns' && map.getLayer('poi')) map.setFilter('poi', poiFilter(settings.transitSigns)); if (view().name === 'directions') refreshRoutes(view()); else rerender('settings'); },
  seg: el => {
    const { key, val } = el.dataset;
    if (key === 'sat') { satellite = val === 'sat'; applyStyle(); } else { saveSettings({ [key]: val }); if (key === 'theme') applyStyle(); }
    rerender('settings');
  },
  wipe: () => ask('Delete everything saved?', 'Home, Work, when you start, places from your calendar, saved places, where you parked, recents, offline maps, your list of road reports and drive times will be removed from this device. This can’t be undone.', 'Delete', () => {
    parkUntil = 0; ['home', 'work', 'saved', 'recents', 'marks', 'drives', 'device', 'parked', 'plans', 'eventPlaces'].forEach(k => localStorage.removeItem('route.' + k)); plansChanged(); drawMarks(); drawCar();
    offline.clear().then(() => { applyStyle(); rerender('settings'); toast('Deleted.'); }).catch(() => toast('The offline maps couldn’t be deleted.'));
  }),
};
function finishPick(p) {
  const { pick } = view();
  if (pick === 'home' || pick === 'work') { if (!p.me) { store.set(pick, p); plansChanged(); } } else {
    const v = stack[stack.length - 2]; v[pick] = p; if (pick === 'to') v.by = null; v.routes = v.trips = null; v.error = null;
    if (!p.me) remember(p);
  }
  back();
}
sheet.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  if (el.dataset.act === 'clear') e.preventDefault();
  ACTIONS[el.dataset.act](el, el.dataset.i != null ? items[+el.dataset.i] : null);
});
$('btn-layers').onclick = () => { if (view().name !== 'settings') go('settings'); };
$('btn-compass').onclick = () => map.easeTo({ bearing: 0, duration: 600 });
const label3d = () => { $('btn-3d').textContent = settings.d3 ? '2D' : '3D'; $('btn-3d').setAttribute('aria-label', settings.d3 ? 'Switch to flat map' : 'Switch to 3D map'); };
$('btn-3d').onclick = () => { saveSettings({ d3: !settings.d3 }); label3d(); map.easeTo({ pitch: settings.d3 ? 55 : 0, zoom: settings.d3 && map.getZoom() > 11 ? Math.max(15.4, map.getZoom()) : map.getZoom(), duration: 1100 }); };
label3d();

/* ---------- map gestures ---------- */
map.on('rotate', () => { const b = map.getBearing(); $('btn-compass').hidden = Math.abs(b) < 1; $('btn-compass').firstElementChild.style.transform = `rotate(${-b}deg)`; });
map.on('moveend', e => {
  const c = map.getCenter(); store.set('view', { center: [c.lng, c.lat], zoom: map.getZoom() });
  const v = view(); if (!nav && v.name === 'results' && v.list && e.originalEvent) $('btn-area').hidden = false;
});
$('btn-area').onclick = () => { const v = view(); v.list = null; v.center = searchCentre(); show(); };
map.on('click', e => {
  if (nav) return;
  if (view().name === 'directions' && map.getLayer('alt-line')) {
    const alt = map.queryRenderedFeatures([[e.point.x - 10, e.point.y - 10], [e.point.x + 10, e.point.y + 10]], { layers: ['alt-line', 'alt-case'] })[0];
    if (alt) ACTIONS.sel({ dataset: { n: alt.properties.i } });
    return;
  }
  if (flightsOn()) {
    const near = map.queryRenderedFeatures([[e.point.x - 16, e.point.y - 16], [e.point.x + 16, e.point.y + 16]], { layers: ['planes'].filter(l => map.getLayer(l)) }).map(f => ({ f, d: map.project(f.geometry.coordinates).dist(e.point) })).sort((a, b) => a.d - b.d)[0];
    const p = near && sky.planes.get(near.f.properties.hex); if (p) openFlight(p);
    return;
  }
  const f = map.queryRenderedFeatures([[e.point.x - 8, e.point.y - 8], [e.point.x + 8, e.point.y + 8]], { layers: ['poi', 'airport-name'].filter(l => map.getLayer(l)) })[0];
  if (f?.properties.name) openPlace({ name: f.properties['name:latin'] || f.properties.name, kind: api.pretty(f.properties.subclass || f.properties.class), coord: f.geometry.coordinates });
  else if (!wide.matches && view().name === 'home') snap('peek');
});
let lastDrop = 0;
const dropPin = c => {
  if (nav || Date.now() - lastDrop < 900) return; lastDrop = Date.now();
  navigator.vibrate?.(15); go('place', { place: { name: 'Dropped pin', dropped: true, coord: [c.lng, c.lat] } });
};
map.on('contextmenu', e => dropPin(e.lngLat));

/* ================= navigation ================= */
let nav = null, follow = true, wake = null, last = null, limitShown = null;
async function keepAwake() { if (window.RouteNative) return RouteNative.keepAwake(true); try { wake = await navigator.wakeLock?.request('screen'); } catch { /* battery saver can refuse */ } }
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return; if (view().name === 'settings') rerender('settings'); // they may have just changed something in the phone's settings
  if (!nav) return; keepAwake(); refreshMarks();
  if (!last) return; // nothing was drawn while away, so catch the map up in one go
  if (last.line && !nav.done) drawRoutes([nav.route], 0, last.line);
  gliding++; meMarker.setLngLat(last.coord); if (last.heading != null) meMarker.setRotation(last.heading); moveCamera(last, true);
});
/** Fixes from the Android app while navigating. They keep coming when Route isn't on screen, when the page gets none of its own. */
window.onRouteFix = (latitude, longitude, accuracy, speed, heading, age = 0) => { native = Date.now(); onFix({ native: true, timestamp: native - age, coords: { latitude, longitude, accuracy, speed, heading } }); };
window.onRouteEnd = () => { if (nav) back(); };
let sent = '';
/** Puts the next turn in the phone's notification, only when something in it changed. */
function sendNative(turn, total, done) {
  if (!window.RouteNative?.navigate || !nav || nav.done) return;
  const dist = $('nav-dist').textContent, road = $('nav-road').textContent, now = JSON.stringify({ turn, title: [dist, road].filter(Boolean).join(' · '), text: trip ? `${trip.at} arrival · ${trip.time} · ${trip.left}` : '', chip: /\d/.test(dist) ? dist : '', total: Math.round(total) || 1, done: Math.round(done) || 0 });
  if (now !== sent) RouteNative.navigate(sent = now);
}
function endNative(arrived) { sent = ''; window.RouteNative?.navEnd?.(!!arrived); }

function startNav(route, dest) {
  const d = me ? distance(me.coord, route.coords[0]) : Infinity;
  if (d > 1000) return toast('You’re too far from the start of this route.');
  history.pushState({ depth: stack.length }, ''); stack.push({ name: 'navigating', height: 'peek' });
  token++; clearPins(); follow = true; last = null; trip = null;
  document.body.classList.add('navigating'); $('nav').hidden = false; $('btn-area').hidden = true;
  $('nav-then').hidden = $('nav-lanes').hidden = $('nav-ask').hidden = true; parking = route.mode === 'drive' ? new ParkWatch() : null; parkUntil = 0; clearTimeout(parkT); $('btn-recentre').hidden = true; $('limit').hidden = true; speedy = new SpeedWatch(); warnedCams = new Set();
  meMarker.getElement().classList.add('nav');
  tripPins(dest); drawRoutes([route]); voiceIcon(); keepAwake();
  nav = new Navigator(route, dest, {
    update: onNav, arrive: onArrive,
    stop: s => { tripPins(dest); alertBar('flag', `You’ve reached ${s.name}`, 5000); },
    reroute: async r => {
      if (r.mode === 'drive' && !r.offline) traffic.prepare(r).then(() => { if (r.known >= 0.1 && nav?.route === r) r.forecast = traffic.predict(r, new Date()); }).catch(() => {}); // limits and prediction follow when they load
      last = null; tripPins(dest); drawRoutes([r]); alertBar('navigation', r.offline ? 'New route, from your saved map' : 'New route', 3000); findCameras(r); },
    rerouteFailed: () => alertBar('cloud-off', 'Couldn’t reroute. Trying again', 4000),
  });
  tilt(true); findCameras(route); nav.begin(); nav.update(me); refreshMarks(true);
}
VIEWS.navigating = () => {};
function tripPins(dest) { clearPins(); if (nav?.via) pin(nav.via.coord, { color: '#0a6cf0', ic: 'flag' }); pin(dest.coord); }
function stopNav() {
  endLive('stopped'); if (!parkUntil) endNative(); cams = null; drawCameras([]); $('speed').classList.remove('over', 'told');
  nav?.stop(); nav = null; window.RouteNative?.keepAwake(false); wake?.release?.().catch(() => {}); wake = null;
  document.body.classList.remove('navigating'); $('nav').hidden = true; $('nav-alert').hidden = $('nav-ask').hidden = true;
  const el = meMarker?.getElement(); el?.classList.remove('nav'); meMarker?.setRotation(0); if (me) meMarker.setLngLat(me.coord);
  gliding++; tilt(true); map.easeTo({ pitch: settings.d3 ? 50 : 0, bearing: 0, duration: 800 });
}
const cameraPad = () => (wide.matches ? { left: 420, right: 0, top: innerHeight * 0.35, bottom: 0 } : { left: 0, right: 0, top: innerHeight * 0.42, bottom: 60 });
function moveCamera(u, now) {
  if (!follow || !u) return;
  const sp = me?.speed || 0, drive = nav.route.mode === 'drive';
  const zoom = !drive ? 17.5 : u.toNext < 250 ? 17.3 : sp > 24 ? 15 : sp > 13 ? 16 : 16.8;
  map.easeTo({ center: u.coord, bearing: u.heading ?? map.getBearing(), pitch: drive ? 55 : 35, zoom, offset: offsetFor(cameraPad()), duration: now ? 0 : 950, easing: t => t });
}
let trip = null; // exactly what's on screen, so a shared arrival time never disagrees with it
function showTrip(seconds, meters) {
  const at = fmtClock(seconds), day = fmtDay(seconds); trip = { at: [at, day].filter(Boolean).join(' '), time: fmtTime(seconds), left: fmtDist(meters), arrive: Date.now() + seconds * 1000, meters };
  $('nav-eta').textContent = at; $('nav-eta').nextElementSibling.textContent = day || 'arrival'; $('nav-time').textContent = fmtShort(seconds); $('nav-left').textContent = trip.left;
}
function onNav(u) {
  const prev = last, away = document.hidden, total = nav.route.meters; last = u; let turn = 'navigation';
  queueMicrotask(() => { sendLive(); sendNative(turn, total, u.along ?? 0); }); // once this fix's numbers are on screen
  if (!away) { glide(u.coord, u.heading); moveCamera(u); }
  const sp = me.speed == null ? null : api.toSpeed(me.speed);
  $('speed').firstElementChild.textContent = sp ?? '–'; $('speed').lastElementChild.textContent = settings.units === 'mi' ? 'mph' : 'km/h';
  if (u.approach != null) {
    $('nav-icon').innerHTML = icon('navigation', 48); $('nav-dist').textContent = fmtDist(u.approach);
    $('nav-road').textContent = 'to ' + (u.street || 'the route');
    showTrip(nav.route.forecast?.seconds ?? nav.route.seconds, nav.route.meters);
    $('nav-then').hidden = $('nav-lanes').hidden = true; $('limit').hidden = true;
    return;
  }
  if (u.rest) {
    turn = 'flag';
    $('nav-icon').innerHTML = icon('flag', 48); $('nav-dist').textContent = 'At your stop'; $('nav-road').textContent = u.rest;
    showTrip(u.seconds, u.remaining);
    $('nav-then').hidden = $('nav-lanes').hidden = true; $('limit').hidden = true; $('speed').classList.remove('over');
    return;
  }
  if (u.off) {
    $('nav-icon').innerHTML = icon('navigation', 48); $('nav-dist').textContent = u.rerouting ? 'Rerouting' : 'Off route'; $('nav-road').textContent = u.rerouting ? 'Finding a new way' : u.back ? 'You’re going the wrong way' : 'No signal for a new route yet';
    $('nav-then').hidden = $('nav-lanes').hidden = true; $('limit').hidden = true; $('speed').classList.remove('over');
    return;
  }
  const { next, then } = u;
  if (prev?.next !== next && !calm.matches) $('nav-main').animate([{ opacity: 0, translate: '0 18px' }, { opacity: 1, translate: '0 0' }], { duration: 380, easing: 'cubic-bezier(.2,.9,.25,1.1)' });
  turn = turnIcon(next.type); $('nav-icon').innerHTML = icon(turn, 48); $('nav-dist').textContent = fmtDist(u.toNext);
  const sign = next.sign?.exit_toward_elements?.map(x => x.text).slice(0, 2).join(', ');
  $('nav-road').textContent = sign ? 'Towards ' + sign : next.stop ? next.stop : next.type >= 4 && next.type <= 6 ? nav.dest.name : next.street_names?.[0] || next.instruction;
  const soon = then && next.stop == null && next.meters < 300;
  showLanes(next, u.toNext);
  $('nav-then').hidden = !soon; if (soon) $('nav-then').innerHTML = 'Then ' + icon(turnIcon(then.type), 20);
  showTrip(u.seconds, u.remaining);
  limitShown = u.limit && api.limitNumber(u.limit);
  $('limit').hidden = !limitShown; $('limit').textContent = limitShown || '';
  $('speed').classList.toggle('over', !!limitShown && sp > limitShown + 2);
  const fast = nav.route.mode === 'drive' && speedy.check(me.speed, u.limit, settings.units === 'mi') && settings.speedAlert;
  // Start the line where the marker is now, since it takes a second to glide to the new fix.
  const tail = (prev?.line && !u.unsure && prev.along <= u.along ? prev : u).line;
  if (!away) drawRoutes([nav.route], 0, tail);
  warnMarks(u);
  if (!warnCameras(u) && fast) tooFast(`Check your speed. The limit is ${limitShown}.`);
}
function onArrive(dest, trip) {
  endLive('arrived'); window.RouteNative?.navigate?.(JSON.stringify({ turn: 'flag', title: 'You’ve arrived', text: dest.name, chip: '', total: 1, done: 1 })); if (trip.route.mode !== 'drive') endNative(true); // after a drive it keeps going until the car is parked
  const drove = trip.route.mode === 'drive'; if (drove) watchParking();
  const el = $('dialog'), guess = trip.route.forecast && trip.route.forecast.seconds * trip.share;
  const learnt = guess ? traffic.learnDrive(trip.seconds, guess) : false;
  el.innerHTML = `<div class="title"><div><h1>You’ve arrived</h1><p>${esc(dest.name)}</p>${learnt ? `<p>Took ${fmtTime(trip.seconds)}, predicted ${fmtTime(guess)}. Your next predictions will use this.</p>` : ''}${drove ? '<p>Route will remember where you park.</p>' : ''}</div></div><div class="actions" style="margin:16px 0 0"><button class="act main" data-x>Done</button></div>`;
  el.querySelector('[data-x]').onclick = () => { el.close(); if (nav) back(); };
  el.showModal();
}
map.on('dragstart', () => { if (nav) { follow = false; $('btn-recentre').hidden = false; } });
$('btn-recentre').onclick = () => { follow = true; $('btn-recentre').hidden = true; moveCamera(last); };
$('btn-overview').onclick = () => {
  if (!nav) return; follow = false; $('btn-recentre').hidden = false;
  const cs = nav.route.coords.slice(last?.index || 0);
  map.fitBounds(cs.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(cs[0], cs[0])), { pitch: 0, bearing: 0, padding: wide.matches ? { left: 440, top: 60, right: 90, bottom: 60 } : { left: 50, right: 90, top: 190, bottom: 190 } });
};
$('btn-end').onclick = () => {
  // Most people end a drive once they find a space, a little before the destination itself.
  if (nav?.route.mode === 'drive' && nav.pos && me && distance(me.coord, nav.dest.coord) < 800) { watchParking(); toast('Route will remember where you park'); }
  back();
};

/* ---------- parking ---------- */
let carPin = null, parking = null, parkUntil = 0, parkT;
/** After a drive, keeps improving the saved spot until they walk away from the car, for three minutes at most. */
function watchParking() {
  parkUntil = Date.now() + 180000; clearTimeout(parkT); parkT = setTimeout(() => { parkUntil = 0; endNative(true); }, 180000);
  if (!keepSpot() && me && !(me.speed > 1)) park(parking?.spot || me);
}
function keepSpot() {
  if (Date.now() > parkUntil || !parking?.spot || parking.spot.fixes < 3) return false;
  const p = store.get('parked', null), s = parking.spot, old = p?.trip === parkUntil;
  if (!old) park(s, parkUntil); else if (distance(p.coord, s.coord) > 1 || p.accuracy !== s.accuracy) { store.set('parked', { ...p, coord: s.coord, accuracy: s.accuracy }); drawCar(); }
  if (parking.left) { parkUntil = 0; clearTimeout(parkT); endNative(true); } return true;
}
function park(fix, trip) {
  if (!fix) return false;
  const p = { coord: fix.coord, accuracy: Math.round(fix.accuracy || 0), at: Date.now(), trip }; store.set('parked', p); drawCar();
  api.reverse(p.coord).then(a => { const now = store.get('parked', null); if (a && now?.at === p.at) { store.set('parked', { ...now, near: a.address.split(',')[0] }); rerender('home'); } }).catch(() => {});
  return true;
}
function drawCar() {
  carPin?.remove(); const p = store.get('parked', null); if (!p) { carPin = null; return; }
  const el = document.createElement('div'); el.className = 'mark'; el.style.setProperty('--c', '#1d8a4a'); el.innerHTML = icon('car', 19); el.title = 'Where you parked';
  el.onclick = e => { e.stopPropagation(); if (!nav && !view().place?.parked) ACTIONS.car(); };
  carPin = new maplibregl.Marker({ element: el, draggable: !!view().place?.parked }).setLngLat(p.coord).addTo(map);
  carPin.on('dragend', () => { // GPS can only get so close, so they can put it exactly right
    const c = carPin.getLngLat(), now = { ...store.get('parked', p), coord: [c.lng, c.lat], accuracy: 0, moved: true }; parkUntil = 0; store.set('parked', now);
    const v = view(); if (v.place?.parked) { Object.assign(v.place, now); rerender('place'); toast('Parking spot moved'); }
  });
}

/* ---------- stops and sharing while driving ---------- */
const STOPS = ['fuel', 'food', 'coffee', 'ev', 'grocery', 'parking'];
let asking = 0;
const dialogTop = (t, sub) => `<div class="title"><div><h1>${esc(t)}</h1>${sub ? `<p>${esc(sub)}</p>` : ''}</div><button class="round" data-x aria-label="Close">${icon('x', 19)}</button></div>`;
$('btn-trip').onclick = () => {
  const el = $('dialog'); asking++;
  el.innerHTML = dialogTop('Your trip', 'Best left to a passenger') + `<h2>${nav.via ? 'Swap your stop' : 'Add a stop'}</h2><div class="grid" style="margin-top:0">${STOPS.map(id => { const c = api.CATEGORIES.find(x => x.id === id); return `<button data-k="${id}">${badge(c.icon, c.color)}${c.label}</button>`; }).join('')}</div>
    ${nav.via ? `<div class="actions" style="margin:12px 0 0"><button class="act" data-drop>${icon('trash-2')}Remove stop</button></div>` : ''}
    <h2>Share your arrival time</h2><div class="list">${live.active()
      ? `<button class="row" data-again>${badge('share-2', '#0a6cf0')}<div><b>Send the live link again</b><small>Sharing is on until you arrive</small></div></button><button class="row" data-stop>${badge('x', '#d5383d')}<div><b>Stop sharing</b><small>Your position is deleted straight away</small></div></button>`
      : `<button class="row wrap" data-live>${badge('navigation', '#1d8a4a')}<div><b>Share live</b><small>Anyone with the link sees where you are and where you’re going, until you arrive or stop</small></div></button>`}
      <button class="row" data-share>${badge('clock', '#74808d')}<div><b>Send it once</b><small>A message that doesn’t update</small></div></button></div>`;
  el.querySelector('[data-x]').onclick = () => el.close();
  el.querySelector('[data-share]').onclick = () => { el.close(); shareEta(); };
  const on = (k, f) => { const b = el.querySelector(`[data-${k}]`); if (b) b.onclick = () => { el.close(); f(); }; };
  on('live', shareLive); on('again', () => sendText(liveText())); on('stop', () => { endLive('stopped'); alertBar('share-2', 'Live sharing stopped', 4000); });
  if (nav.via) el.querySelector('[data-drop]').onclick = () => { el.close(); setStop(null); };
  el.querySelectorAll('[data-k]').forEach(b => { b.onclick = () => findStops(b.dataset.k); });
  if (!el.open) el.showModal();
};
$('dialog').addEventListener('close', () => { asking++; });
async function findStops(cat) {
  const el = $('dialog'), c = api.CATEGORIES.find(x => x.id === cat), mine = ++asking, r = nav.route;
  const put = html => { el.innerHTML = dialogTop(c.label + ' on your way') + html; el.querySelector('[data-x]').onclick = () => el.close(); };
  put(spinner);
  try {
    const i = nav.pos?.i ?? nav.lo, here = nav.pos?.along ?? r.cum[i], hasCar = r.mode === 'drive';
    const near = (await api.alongRoute(cat, r.coords, r.cum, i)).map(p => { const h = project(r, p.coord, i); return { ...p, ahead: h.along - here, off: h.off }; })
      .filter(p => p.ahead > (hasCar ? 200 : 30)).sort((a, b) => a.ahead - b.ahead).slice(0, 8);
    if (mine !== asking || !nav) return;
    if (!near.length) return put(`<div class="empty"><b>Nothing mapped close to your route</b>Try another kind of stop, or look again further on.</div>`);
    const extra = await api.detours(me.coord, near, nav.dest.coord, r.mode).catch(() => null); // without it, distance off the route is shown instead
    if (mine !== asking || !nav) return;
    const list = near.map((p, k) => ({ ...p, extra: extra?.[k] })).filter(p => !extra || p.extra != null);
    if (!list.length) return put(`<div class="empty"><b>No way to reach these from your route</b>Try another kind of stop.</div>`);
    put(`<div class="list scroll">${list.map((p, k) => `<button class="row" data-n="${k}">${badge(c.icon, c.color)}<div><b>${esc(p.name)}</b><small>${fmtDist(p.ahead)} ahead${extra ? '' : ` · ${fmtDist(p.off)} off your route`}</small></div>${extra ? `<span class="end more">${p.extra < 45 ? 'No extra time' : '+' + fmtTime(p.extra)}</span>` : ''}</button>`).join('')}</div>`);
    el.querySelectorAll('[data-n]').forEach(b => { b.onclick = () => { el.close(); setStop(slim(list[+b.dataset.n])); }; });
  } catch {
    if (mine !== asking || !nav) return;
    put(failed(`${c.label} didn’t load`)); el.querySelector('[data-act=retry]').onclick = () => findStops(cat);
  }
}
async function setStop(place) {
  alertBar('flag', place ? 'Adding your stop' : 'Removing your stop', 15000);
  try { await nav.setStop(place); } catch { if (nav) alertBar('cloud-off', place ? 'Couldn’t add that stop' : 'Couldn’t remove the stop', 4000); }
}
/** One message with the arrival time as it stands now. It doesn't update after it's sent, and says it's an estimate. */
async function shareEta() {
  const { at, time, left } = trip || {};
  if (!at) return toast('Your arrival time isn’t ready yet.');
  const text = `I’m on my way to ${nav.dest.name}. I should get there around ${at} (${time}, ${left} to go)${nav.via ? `, with a stop at ${nav.via.name}` : ''}. This is an estimate without live traffic.`;
  return sendText(text);
}
async function sendText(text) {
  if (window.RouteNative?.share) return RouteNative.share(text);
  try {
    if (navigator.share) return await navigator.share({ text });
    await navigator.clipboard.writeText(text); toast('Copied. Paste it into a message.');
  } catch (e) { if (e.name !== 'AbortError') toast('Sharing isn’t available in this browser.'); }
}

/* ---------- live sharing ---------- */
const liveText = () => `I’m on my way to ${nav.dest.name}. Follow my arrival time live: ${live.link()}`;
const liveState = () => ({ coord: me.coord, heading: last?.heading ?? undefined, arrive: trip.arrive, meters: trip.meters, dest: { name: nav.dest.name, coord: nav.dest.coord }, via: nav.via?.name, resting: !!last?.rest, mode: nav.route.mode });
function sendLive() {
  if (live.active() && nav && trip && me) live.update(liveState).then(ok => { if (!ok) { liveBadge(); if (nav) alertBar('share-2', 'Live sharing has ended', 4000); } });
}
const liveBadge = () => { $('btn-trip').classList.toggle('live', live.active()); $('btn-trip').setAttribute('aria-label', live.active() ? 'Trip options. You’re sharing live' : 'Trip options'); };
async function shareLive() {
  if (!trip || !me) return toast('Your arrival time isn’t ready yet.');
  const mine = nav; alertBar('share-2', 'Making your link', 12000);
  try { await live.start(liveState()); } catch (e) { if (nav) alertBar('cloud-off', e.message, 5000); return; }
  if (nav !== mine || nav.done) return void live.stop(nav?.done ? 'arrived' : 'stopped'); // the drive ended while the link was being made
  liveBadge(); alertBar('share-2', 'Sharing live until you arrive', 5000); sendText(liveText());
}
function endLive(how) {
  if (!live.active()) return;
  live.stop(how).then(ok => { if (!ok) toast('No signal, so your link couldn’t be switched off. It ends by itself within 30 minutes.'); }); liveBadge();
}

/* ---------- app updates (Android app only) ---------- */
function updateBlock() {
  if (!window.RouteNative?.updateState) return '';
  const u = JSON.parse(RouteNative.updateState());
  const [text, act, label] = { off: ['This copy doesn’t have an update address yet'], checking: ['Checking…'], ready: ['An update is ready. It starts next time you open Route.', 'restart', 'Restart now'], app: ['A new version needs installing from Route’s website'], failed: ['Couldn’t check for updates', 'checkupdate', 'Try again'], current: ['You have the latest version', 'checkupdate', 'Check again'] }[u.state] || ['Checks by itself', 'checkupdate', 'Check now'];
  return `<h2>App version ${u.build}</h2><div class="list"><div class="row wrap"><div><b>${text}</b></div>${act ? `<button class="link" data-act="${act}">${label}</button>` : u.state === 'app' ? `<a href="${esc(u.site)}" target="_blank" rel="noopener">Open</a>` : ''}</div></div>`;
}
window.onRouteUpdate = state => { if (state === 'ready' && !nav) toast('Route has an update. It starts next time you open the app.'); rerender('settings'); };
const voiceIcon = () => { $('btn-voice').innerHTML = icon(settings.voice ? 'volume-2' : 'volume-x'); $('btn-voice').setAttribute('aria-pressed', settings.voice); };
$('btn-voice').onclick = () => { saveSettings({ voice: !settings.voice }); if (!settings.voice) hush(); voiceIcon(); toast(settings.voice ? 'Voice on' : 'Voice off'); };

/* ---------- road reports ---------- */
const MARKS = { police: ['siren', '#3566d6', 'Police'], crash: ['car', '#d5383d', 'Crash'], hazard: ['triangle-alert', '#d98200', 'Hazard'], works: ['construction', '#c25a12', 'Roadworks'], closed: ['octagon-x', '#8b2f33', 'Road closed'] };
// Police warnings while driving are banned or restricted in these countries, so Route hides them there.
const NO_POLICE = BANNED;
let country = null, countryAt = null;
function findCountry() {
  if (!me || (countryAt && distance(countryAt, me.coord) < 5000)) return;
  countryAt = me.coord; api.reverse(me.coord).then(p => { country = p?.country || null; drawMarks(); }).catch(() => { countryAt = null; });
}
const policeOk = () => !!country && !NO_POLICE.includes(country);
let markPins = []; const warned = new Set(), asked = new Set();
const marks = () => reports.all().filter(m => MARKS[m.kind] && (m.kind !== 'police' || policeOk()));
const backing = m => (m.local ? 'Only on this phone' : m.drivers > 1 ? `Reported by ${m.drivers} drivers` : m.mine ? 'Reported by you' : 'Reported by 1 driver');
const ago = m => { const n = Math.round((Date.now() - m.at) / 60000); return n < 1 ? 'just now' : n < 60 ? `${n} min ago` : n < 2880 ? `${Math.round(n / 60)} hr ago` : `${Math.round(n / 1440)} days ago`; };
function drawMarks() {
  markPins.forEach(m => m.remove());
  markPins = marks().map(m => {
    const [ic, color, label] = MARKS[m.kind], el = document.createElement('div');
    el.className = 'mark' + (m.drivers > 1 ? '' : ' one'); el.style.setProperty('--c', color); el.innerHTML = icon(ic, 19); el.title = `${label}. ${backing(m)}`;
    el.onclick = e => { e.stopPropagation(); openMark(m); };
    return new maplibregl.Marker({ element: el }).setLngLat(m.coord).addTo(map);
  });
}
const sendVote = (m, there) => reports.vote(m, there).then(() => { drawMarks(); toast(there ? 'Thanks, still there' : m.mine ? 'Removed' : 'Thanks, noted'); }).catch(e => toast(e.status ? e.message : 'That didn’t send. Check your connection.'));
function openMark(m) {
  const el = $('dialog'), label = MARKS[m.kind][2];
  el.innerHTML = `<div class="title"><div><h1>${label}</h1><p>${backing(m)}, ${ago(m)}</p></div><button class="round" data-x aria-label="Close">${icon('x', 19)}</button></div><div class="actions" style="margin:16px 0 0">${m.mine ? '<button class="act" data-no>Remove</button>' : '<button class="act" data-no>Not there</button><button class="act main" data-yes>Still there</button>'}</div>`;
  el.querySelector('[data-x]').onclick = () => el.close();
  el.querySelector('[data-no]').onclick = () => { el.close(); sendVote(m, false); };
  if (!m.mine) el.querySelector('[data-yes]').onclick = () => { el.close(); sendVote(m, true); };
  el.showModal();
}
/** Keeps nearby reports fresh while the page is in view. */
async function refreshMarks(force) {
  if ((document.hidden && !nav) || flightsOn()) return;
  const c = nav || view().name === 'home' && me && !map.isMoving() ? me?.coord : null, at = c || (map.getZoom() >= 9 ? map.getCenter().toArray() : null);
  if (nav) findCountry();
  if (at && await reports.load(at, force)) drawMarks();
}
setInterval(refreshMarks, 30000); map.on('moveend', () => { if (!nav) { if (me) findCountry(); refreshMarks(); } });
$('btn-report').onclick = () => {
  const el = $('dialog'), coord = last?.coord || me.coord, heading = last?.heading ?? me.heading; // where you were when you tapped
  el.innerHTML = `<div class="title"><div><h1>What’s here?</h1><p>${reports.isOnline() ? 'Shared with drivers nearby. Your name is never attached.' : 'Sharing isn’t available right now, so this stays on your phone.'}</p></div><button class="round" data-x aria-label="Close">${icon('x', 19)}</button></div><div class="grid">${Object.entries(MARKS).filter(([k]) => k !== 'police' || policeOk()).map(([k, [ic, c, l]]) => `<button data-k="${k}">${badge(ic, c)}${l}</button>`).join('')}</div>`;
  el.querySelector('[data-x]').onclick = () => el.close();
  el.querySelectorAll('[data-k]').forEach(b => { b.onclick = async () => {
    el.close(); const label = MARKS[b.dataset.k][2];
    try { const r = await reports.add(b.dataset.k, coord, heading); warned.add(r.id); asked.add(r.id); drawMarks(); toast(r.shared ? `${label} shared with drivers nearby` : `${label} saved on this phone only`); } catch (e) { toast(e.message); }
  }; });
  el.showModal();
};
const spots = new WeakMap(); // where each report sits along the current route
function spotOf(r, m) {
  if (!spots.has(r)) spots.set(r, new Map());
  const s = spots.get(r);
  if (!s.has(m.id)) { const p = project(r, m.coord), way = bearing(r.coords[p.i], r.coords[p.i + 1]); s.set(m.id, p.off < 50 && (m.heading == null || Math.abs(((m.heading - way + 540) % 360) - 180) < 75) ? p.along : null); }
  return s.get(m.id);
}
let askT;
// Banners sit under the turn panel, whatever its height and even while it is sliding in.
new ResizeObserver(() => { const t = $('nav-top'); if (t.offsetHeight) document.documentElement.style.setProperty('--nav-b', t.offsetTop + t.offsetHeight + 12 + 'px'); }).observe($('nav-top'));
function warnMarks(u) {
  for (const m of marks()) {
    const at = spotOf(nav.route, m); if (at == null) continue;
    const ahead = at - u.along, [ic, , label] = MARKS[m.kind];
    if (ahead > 0 && ahead < Math.max(600, (me.speed || 0) * 30) && !warned.has(m.id)) {
      warned.add(m.id); alertBar(ic, `${label} ahead, ${fmtDist(ahead)}`, 7000); nav.say(`${label} reported ahead`);
    } else if (ahead < -30 && ahead > -300 && warned.has(m.id) && !asked.has(m.id) && !m.mine && !document.hidden) { asked.add(m.id); stillThere(m, label); }
  }
}
/* ---------- speed ---------- */
let cams = null, camPins = [], warnedCams = new Set(), speedy = new SpeedWatch(), toldT;
function findCameras(route) {
  cams = null; drawCameras([]); if (route.mode !== 'drive' || !settings.cameras) return;
  const mine = cams = new Cameras(route, list => { if (cams === mine) drawCameras(list); }); mine.warned = warnedCams; // a new route shouldn't repeat a warning
  mine.load(0);
}
function drawCameras(list) {
  camPins.forEach(m => m.remove());
  camPins = list.map(c => {
    const el = document.createElement('div'), label = c.average ? 'Average speed camera' : 'Speed camera'; el.className = 'mark cam'; el.style.setProperty('--c', '#4a4f57'); el.innerHTML = icon('camera', 19); el.title = label;
    el.onclick = e => { e.stopPropagation(); toast(`${label}${c.limit ? `, limit ${api.limitNumber(c.limit)}` : ''}, from the open map`); };
    return new maplibregl.Marker({ element: el }).setLngLat(c.coord).addTo(map);
  });
}
function warnCameras(u) {
  if (!cams) return false; cams.load(u.along);
  const c = cams.ahead(u.along, me.speed || 0); if (!c) return false;
  const label = c.average ? 'Average speed camera' : 'Speed camera', limit = c.limit || u.limit, n = limit && Math.round(api.limitNumber(limit)), over = n && me.speed != null && api.toSpeed(me.speed) > n + 2;
  alertBar('camera', `${label}, ${fmtDist(c.along - u.along)}${n ? `, limit ${n}` : ''}`, 9000); nav.say(`${label} ahead.${n ? ` The limit is ${n}.` : ''}`);
  if (over && settings.speedAlert) tooFast(); return true;
}
/** With the voice off this is a buzz and a pulse, so it still can't be missed. */
function tooFast(words) {
  const el = $('speed'); el.classList.remove('told'); void el.offsetWidth; el.classList.add('told'); clearTimeout(toldT); toldT = setTimeout(() => el.classList.remove('told'), 1600);
  if (words) nav.say(words); if (!settings.voice) navigator.vibrate?.([120, 90, 120]);
}
function stillThere(m, label) {
  const a = $('nav-ask'), done = there => { a.hidden = true; clearTimeout(askT); if (there != null) sendVote(m, there); };
  a.innerHTML = `<span>${label} still there?</span><button data-no>No</button><button data-yes>Yes</button>`;
  a.querySelector('[data-no]').onclick = () => done(false); a.querySelector('[data-yes]').onclick = () => done(true);
  $('nav-alert').hidden = true; a.hidden = false; clearTimeout(askT); askT = setTimeout(done, 10000);
}

/* ---------- lanes ---------- */
// Direction bits come from the router: straight 2, sharp left 4, left 8, slight left 16, slight right 32, right 64, sharp right 128, U-turn 256.
const LANE = { 2: 'M12 21V4M7.5 8.5 12 4l4.5 4.5', 4: 'M14 21V7L6 15M6 9.5V15h5.5', 8: 'M14 21v-8q0-3-3-3H4M8 6l-4 4 4 4', 16: 'M14 21v-6L6.5 7M6 12.5V6.5h6', 256: 'M16 21V9a4 4 0 0 0-8 0v7M4.5 12.5 8 16l3.5-3.5' };
const laneArt = d => (LANE[d] ? `<path d="${LANE[d]}"/>` : { 32: 16, 64: 8, 128: 4 }[d] ? `<path transform="matrix(-1 0 0 1 24 0)" d="${LANE[{ 32: 16, 64: 8, 128: 4 }[d]]}"/>` : '');
function showLanes(step, toNext) {
  const l = nav.route.mode === 'drive' && toNext < Math.max(500, (me.speed || 0) * 35) && step.lanes?.length > 1 && step.lanes.some(x => x.active) ? step.lanes : null, el = $('nav-lanes');
  el.hidden = !l; if (!l) return;
  const html = l.map(x => { const ds = [2, 4, 8, 16, 32, 64, 128, 256].filter(d => x.directions & d); return `<span class="${x.active ? 'use' : ''}"><svg viewBox="0 0 24 24">${ds.filter(d => !(x.active & d)).map(d => `<g>${laneArt(d)}</g>`).join('')}${ds.filter(d => x.active & d).map(d => `<g class="on">${laneArt(d)}</g>`).join('') || (x.active ? '<g class="on">' + laneArt(2) + '</g>' : '')}</svg></span>`; }).join('');
  if (el.dataset.k !== html) { el.dataset.k = html; el.innerHTML = html; el.setAttribute('aria-label', laneHint(l) || 'Lanes'); }
}

/* ================= small UI pieces ================= */
let toastT, alertT;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 3800); }
function alertBar(ic, msg, ms) { const a = $('nav-alert'); a.innerHTML = icon(ic, 20) + esc(msg); a.hidden = false; clearTimeout(alertT); alertT = setTimeout(() => { a.hidden = true; }, ms); }
function ask(title, text, yes, fn) {
  const el = $('dialog');
  el.innerHTML = `<div class="title"><div><h1>${esc(title)}</h1><p>${esc(text)}</p></div></div><div class="actions" style="margin:16px 0 0"><button class="act" data-no>Cancel</button><button class="act main" data-yes>${esc(yes)}</button></div>`;
  el.querySelector('[data-no]').onclick = () => el.close(); el.querySelector('[data-yes]').onclick = () => { el.close(); fn(); };
  el.showModal();
}

$('btn-layers').innerHTML = icon('layers'); $('btn-locate').innerHTML = icon('locate'); $('btn-overview').innerHTML = icon('map'); $('btn-trip').innerHTML = icon('plus'); $('btn-report').innerHTML = icon('triangle-alert', 28);
drawMarks(); drawCar(); show();
window.RouteNative?.ready?.(); // tells the Android app this version starts properly, so it won't be rolled back
addEventListener('offline', () => toast(offline.saved().length ? 'You’re offline. Using your saved maps.' : 'You’re offline. Search and new routes need a connection.'));
if ('serviceWorker' in navigator && isSecureContext && !window.RouteNative) navigator.serviceWorker.register('sw.js').catch(() => {});
