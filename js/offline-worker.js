// Downloads, searches and finds routes on saved areas, away from the map so it stays smooth.
import { readTile, tileX, tileY, lonOf, latOf } from './offline-tiles.js';
import { Builder, Network, listPlaces, tidyPlaces, searchPlaces, placesNear } from './offline-graph.js';
import { db, get, put, all, drop, zip, unzip } from './offline-store.js';

// OpenFreeMap allows saving areas for offline use up to 3,000 tiles and 50 MB a time, 4 requests at once, when someone asks for it.
// https://openfreemap.org/tos/ Stay under all three, and never download without being asked.
const MAX_TILES = 2900, MAX_BYTES = 48e6, AT_ONCE = 4;
const SITE = 'https://tiles.openfreemap.org', OVERPASS = 'https://overpass-api.de/api/interpreter';
const LAYERS = ['transportation', 'transportation_name', 'poi', 'place'];
const FONTS = ['Noto Sans Regular', 'Noto Sans Bold', 'Noto Sans Italic'].flatMap(f => ['0-255', '256-511', '512-767', '7680-7935', '8192-8447'].map(r => f + '/' + r));

let stop = null;
const wait = ms => new Promise(r => setTimeout(r, ms));
async function grab(url, signal) {
  for (let go = 0; ; go++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) });
      if (r.status === 404 || r.status === 204) return { data: new ArrayBuffer(0), sent: 0 }; // open sea has no tile
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return { data: await r.arrayBuffer(), sent: +r.headers.get('content-length') || 0 };
    } catch (e) { if (signal.aborted) throw signal.reason; if (go === 5) throw e; await wait(Math.min(5000, 600 * 2 ** go)); }
  }
}
/** Runs the jobs a few at a time. When one fails the rest stop too, and nothing is still being written once this ends. */
async function pool(jobs, work) {
  let i = 0, bad = null;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (i < jobs.length && !bad) { try { await work(jobs[i++]); } catch (e) { bad ||= e; } } }));
  if (bad) throw bad;
}

async function rules(box, signal) {
  const q = `[out:json][timeout:60][bbox:${box.map(v => v.toFixed(5)).join(',')}];relation[type=restriction][~"^restriction(:motorcar|:motor_vehicle)?$"~"^(no|only)_"]->.r;.r out body;node(r.r:"via");out skel;way(r.r);out skel geom;way[highway][junction~"^(roundabout|circular)$"];out tags geom;way[highway~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service)(_link)?$"][~"^(motor_vehicle|motorcar|vehicle)$"~"^(no|private)$"];out tags geom;`;
  for (let go = 0; go < 3; go++) {
    try {
      const r = await fetch(OVERPASS + '?data=' + encodeURIComponent(q), { signal: AbortSignal.any([signal, AbortSignal.timeout(75000)]) });
      const j = r.ok && await r.json(); if (j && !j.remark) return j.elements;
    } catch { if (signal.aborted) throw signal.reason; }
    await wait(4000 * (go + 1));
  }
  return null;
}

/** Saves the map in a square around a point, nearest first, until it reaches the size asked for or the download limit. */
async function download({ id, name, center, reach }, tell) {
  stop?.abort(); const mine = stop = new AbortController(), { signal } = mine, fresh = [];
  try {
    const meta = JSON.parse(new TextDecoder().decode((await grab(SITE + '/planet', signal)).data)), url = meta.tiles[0], version = /planet\/([^/]+)\//.exec(url)?.[1] || url;
    const cx = Math.floor(tileX(center[0], 14)), cy = Math.floor(tileY(center[1], 14)), wide = 40075016.7 * Math.cos(center[1] * Math.PI / 180) / 2 ** 14;
    const rings = Math.max(1, Math.min(26, Math.ceil(reach / wide - 0.5))), keys = [], seen = new Set(); let bytes = 0, got = 0, full = -1;
    const total = (2 * rings + 1) ** 2;
    for (let k = 0; k <= rings; k++) {
      const jobs = [];
      for (let x = cx - k; x <= cx + k; x++) for (let y = cy - k; y <= cy + k; y++) {
        if (Math.max(Math.abs(x - cx), Math.abs(y - cy)) !== k || y < 0 || y >= 2 ** 14) continue;
        for (let z = 14; z >= 0; z--) { const key = `${z}/${(((x % 2 ** 14) + 2 ** 14) % 2 ** 14) >> (14 - z)}/${y >> (14 - z)}`; if (seen.has(key)) break; seen.add(key); jobs.push(key); }
      }
      if (keys.length + jobs.length > MAX_TILES) break;
      let over = false;
      await pool(jobs, async key => {
        if (over) return;
        const old = await get('tiles', key);
        if (!old || old.v !== version) {
          const [z, x, y] = key.split('/'), { data, sent } = await grab(url.replace('{z}', z).replace('{x}', x).replace('{y}', y), signal), d = await zip(data);
          bytes += Math.max(sent, d.byteLength); if (!old) fresh.push(key); await put('tiles', key, { v: version, at: Date.now(), d });
        }
        keys.push(key); if (key.startsWith('14/')) got++; if (bytes > MAX_BYTES) over = true;
        tell({ step: 'map', bytes, share: Math.max(got / total, bytes / MAX_BYTES) });
      });
      if (over) break; full = k;
    }
    if (full < 0) throw new Error('This area is too detailed to save');
    tell({ step: 'text', bytes, share: 1 });
    await pool(FONTS, async f => { if (!await get('files', 'font/' + f)) await put('files', 'font/' + f, await zip((await grab(`${SITE}/fonts/${encodeURIComponent(f.split('/')[0])}/${f.split('/')[1]}.pbf`, signal)).data)); });
    await put('files', 'tiles', { url, at: Date.now() });

    tell({ step: 'roads', bytes, share: 1 });
    const box = [latOf(cy + full + 1, 14), lonOf(cx - full, 14), latOf(cy - full, 14), lonOf(cx + full + 1, 14)];
    const laws = await rules(box, signal), b = new Builder(laws), tiles = keys.filter(k => k.startsWith('14/')); let places = [];
    for (const key of tiles) {
      if (signal.aborted) throw signal.reason;
      const [, x, y] = key.split('/').map(Number), t = await get('tiles', key), tile = readTile(await unzip(t.d), LAYERS);
      b.addTile(x, y, tile); for (const p of listPlaces(x, y, tile)) places.push(p);
    }
    const graph = b.finish(); places = tidyPlaces(places);
    if (signal.aborted) throw signal.reason;
    const size = (await Promise.all(keys.map(async k => (await get('tiles', k)).d.byteLength))).reduce((s, x) => s + x, 0);
    const was = await get('areas', id), area = { id, name, center, asked: reach, reach: (full + 0.5) * wide, box, bytes: size, at: Date.now(), version, turns: !!laws, tiles: keys };
    await put('graphs', id, { graph, places }); await put('areas', id, area);
    if (was) await tidy(was.tiles);
    held.delete(id);
    return summary(area);
  } catch (e) {
    if (fresh.length) await tidy(fresh).catch(() => {}); // leave nothing half-saved behind
    if (signal.aborted) throw Object.assign(new Error('Cancelled'), { code: 'cancelled' });
    throw e;
  } finally { if (stop === mine) stop = null; }
}
const summary = ({ tiles, ...a }) => a;
/** Removes tiles that no saved area uses. */
async function tidy(keys) {
  const used = new Set((await all('areas')).flatMap(a => a.tiles));
  await drop('tiles', keys.filter(k => !used.has(k)));
}

const held = new Map(); // the network last used stays ready, since rerouting needs it again quickly
const inside = (a, [lon, lat]) => lat >= a.box[0] && lat <= a.box[2] && lon >= a.box[1] && lon <= a.box[3];
async function load(a) {
  let h = held.get(a.id); if (h) return h;
  const g = await get('graphs', a.id); if (!g) return null;
  held.clear(); held.set(a.id, h = { places: g.places, graph: g.graph, get net() { return (this.made ||= new Network(this.graph)); } }); return h;
}
const OPS = {
  download,
  cancel: async () => { stop?.abort(new Error('Cancelled')); },
  list: async () => (await all('areas')).map(summary).sort((a, b) => b.at - a.at),
  remove: async ({ id }) => { const a = await get('areas', id); await drop('areas', [id]); await drop('graphs', [id]); held.delete(id); if (a) await tidy(a.tiles); },
  clear: async () => { stop?.abort(new Error('Cancelled')); held.clear(); for (const s of ['areas', 'graphs', 'tiles', 'files']) (await db()).transaction(s, 'readwrite').objectStore(s).clear(); },
  route: async ({ points, mode, opts }) => {
    const fit = (await all('areas')).filter(a => points.every(p => inside(a, p))).sort((a, b) => (b.turns - a.turns) || b.at - a.at);
    if (!fit.length) return { error: 'outside' };
    if (mode === 'drive' && !fit[0].turns) return { error: 'turns' };
    const { net } = await load(fit[0]), legs = [];
    for (let i = 1; i < points.length; i++) { const r = net.route(points[i - 1], points[i], mode, { ...opts, heading: i === 1 ? opts.heading : null }); if (r.error) return r; legs.push(r); }
    return { legs };
  },
  search: async ({ q, at }) => merge(at, l => searchPlaces(l, q, at)),
  nearby: async ({ cat, at }) => merge(at, l => placesNear(l, cat, at)),
};
/** Looks in the saved area around you, or in all of them when you're outside every one. */
async function merge(at, look) {
  const areas = (await all('areas')).sort((a, b) => b.at - a.at), here = at && areas.find(a => inside(a, at));
  if (!areas.length) return null; if (here) return look((await load(here)).places);
  const out = []; for (const a of areas) out.push(...look((await load(a)).places)); return out.slice(0, 40);
}
onmessage = async ({ data: { n, op, args } }) => {
  try { postMessage({ n, ok: await OPS[op](args || {}, p => postMessage({ n, progress: p })) }); } catch (e) { postMessage({ n, error: e.message || 'Failed', code: e.code || e.name }); }
};
