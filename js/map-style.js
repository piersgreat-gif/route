// Route's own map theme, drawn over OpenStreetMap vector tiles from OpenFreeMap.
import { PATHS } from './icons.js';

const LIGHT = {
  land: '#f3f2ef', wood: '#cfe6bf', grass: '#dcedcb', park: '#c9e6b4', sand: '#f3e9c9', ice: '#ffffff',
  water: '#a4d7f0', waterText: '#3c7fa3', residential: '#eeedea', commercial: '#f6eedb', hospital: '#fae6e6',
  school: '#f2ebd6', airport: '#e6e7ee', runway: '#ffffff', building: '#e4e2de', buildingLine: '#d3d1cc', low: '#eeece8', mid: '#e2e3e6', high: '#cfd6e2',
  minor: '#ffffff', minorCase: '#dddcd9', major: '#ffffff', majorCase: '#cbccd1', primary: '#ffffff',
  primaryCase: '#b3bac8', motorway: '#c6d2e8', motorwayCase: '#8fa2c4', path: '#cfc3ad', rail: '#c3c0ba',
  boundary: '#b0a9b8', text: '#4b4a47', cityText: '#262523', halo: '#ffffff', parkText: '#3f7a35',
};
const DARK = {
  land: '#1f2226', wood: '#22342a', grass: '#25362b', park: '#24402e', sand: '#38352b', ice: '#3a4046',
  water: '#17374d', waterText: '#7db4d3', residential: '#23262b', commercial: '#2a2a2a', hospital: '#3a2a2c',
  school: '#2f2d28', airport: '#2a2d36', runway: '#3d414b', building: '#2b2f36', buildingLine: '#373c45', low: '#30353d', mid: '#3a424f', high: '#4c5a72',
  minor: '#3b4047', minorCase: '#25282d', major: '#474e59', majorCase: '#25282d', primary: '#566072',
  primaryCase: '#22262d', motorway: '#6c80a6', motorwayCase: '#1f2632', path: '#4a4840', rail: '#50545a',
  boundary: '#6d6878', text: '#c6cad0', cityText: '#f1f3f5', halo: '#1a1c20', parkText: '#8cc587',
};

// Every POI class the tiles carry falls into one of these; anything else is drawn as "other".
export const POI_GROUPS = {
  food: { color: '#f08a24', icon: 'utensils', classes: ['restaurant', 'fast_food', 'ice_cream'] },
  cafe: { color: '#b9793b', icon: 'coffee', classes: ['cafe', 'bakery'] },
  bar: { color: '#c2528b', icon: 'wine', classes: ['bar', 'beer', 'alcohol_shop'] },
  shop: { color: '#e0a100', icon: 'store', classes: ['shop', 'clothing_store', 'grocery', 'hairdresser', 'laundry'] },
  fuel: { color: '#3b7de0', icon: 'fuel', classes: ['fuel', 'car'] },
  parking: { color: '#3b7de0', icon: 'circle-parking', classes: ['parking'] },
  lodging: { color: '#7d63d9', icon: 'bed', classes: ['lodging', 'campsite'] },
  health: { color: '#e5484d', icon: 'cross', classes: ['hospital', 'pharmacy', 'doctors', 'dentist'] },
  park: { color: '#3fa34d', icon: 'trees', classes: ['park', 'garden', 'golf', 'playground', 'zoo', 'dog_park'] },
  rail: { color: '#2f7fd6', icon: 'train-front', classes: ['railway', 'rail', 'entrance', 'station', 'halt', 'subway', 'subway_entrance', 'train_station_entrance'] },
  bus: { color: '#2f7fd6', icon: 'bus', classes: ['bus', 'bus_stop', 'bus_station'] },
  tram: { color: '#2f7fd6', icon: 'tram-front', classes: ['tram_stop', 'aerialway'] },
  ferry: { color: '#2f7fd6', icon: 'ship', classes: ['ferry_terminal'] },
  harbour: { color: '#2f7fd6', icon: 'ship', classes: ['harbor', 'marina', 'dock'] },
  school: { color: '#a0744a', icon: 'graduation-cap', classes: ['school', 'college', 'library'] },
  sight: { color: '#c0579f', icon: 'landmark', classes: ['attraction', 'museum', 'monument', 'castle', 'art_gallery', 'theatre', 'cinema', 'music', 'stadium'] },
  civic: { color: '#74808d', icon: 'landmark', classes: ['bank', 'town_hall', 'post', 'police', 'fire_station', 'office', 'place_of_worship'] },
};
export const TRANSIT = ['rail', 'bus', 'tram', 'ferry'];
/** Which signs the map draws. Fewer when zoomed out, and none for public transport when that's switched off. */
export const poiFilter = signs => ['all', ['has', 'name'], ['<=', ['get', 'rank'], ['step', ['zoom'], 5, 15, 14, 16, 30, 17, 9999]], ...(signs ? [] : [['!', cls(...TRANSIT.flatMap(k => POI_GROUPS[k].classes))]])];
const OTHER = { color: '#8a929b', icon: 'map-pin' };

const darker = hex => `rgb(${[1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.7)).join(',')})`;
const NAME = ['coalesce', ['get', 'name:latin'], ['get', 'name_en'], ['get', 'name']];
const byClass = pick => ['match', ['get', 'class'],
  ...Object.entries(POI_GROUPS).flatMap(([k, g]) => [g.classes, pick(k, g)]), pick('other', OTHER)];
const w = (base, ...stops) => ['interpolate', ['exponential', base], ['zoom'], ...stops];
const cls = (...c) => ['in', ['get', 'class'], ['literal', c]];
const isLine = ['in', ['geometry-type'], ['literal', ['LineString', 'MultiLineString']]];

// One layer per level rather than one per road type: phones slow down with every extra layer.
function roads(c, sat) {
  const kinds = [ // drawn in this order, so bigger roads end up on top
    [['minor', 'service', 'track'], 12, [12, 0.6, 14, 2.4, 16, 8, 20, 40], c.minor, c.minorCase],
    [['secondary', 'tertiary'], 8, [8, 0.6, 12, 2.6, 14, 5, 16, 13, 20, 54], c.major, c.majorCase],
    [['primary', 'trunk'], 6, [6, 0.6, 10, 2, 14, 7, 16, 16, 20, 62], c.primary, c.primaryCase],
    [['motorway'], 4, [4, 0.6, 8, 2, 12, 5, 14, 8, 16, 18, 20, 66], c.motorway, c.motorwayCase],
  ];
  const pick = f => ['match', ['get', 'class'], ...kinds.flatMap((k, i) => [k[0], f(k, i)]), f(kinds[0], 0)];
  const widthAt = (stops, z) => { // the same curve MapLibre draws between two stops
    if (z <= stops[0]) return stops[1];
    let i = 0; while (i < stops.length - 4 && z > stops[i + 2]) i += 2;
    const [z0, a, z1, b] = stops.slice(i, i + 4);
    return a + (b - a) * (1.5 ** (z - z0) - 1) / (1.5 ** (z1 - z0) - 1);
  };
  const width = casing => w(1.5, ...[4, 6, 8, 10, 12, 14, 16, 20].flatMap(z => [z, pick(k => { const v = widthAt(k[2], z); return +(casing ? v * 1.12 + 1.2 : v).toFixed(3); })]));
  // Tunnels first and faded, then surface roads, then bridges on top.
  return [
    ['tunnel', ['==', ['get', 'brunnel'], 'tunnel'], 0.45],
    ['road', ['!', ['in', ['coalesce', ['get', 'brunnel'], ''], ['literal', ['tunnel', 'bridge']]]], 1],
    ['bridge', ['==', ['get', 'brunnel'], 'bridge'], 1],
  ].flatMap(([level, test, fade]) => [true, false].map(casing => ({
    id: level + (casing ? '-case' : ''), type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 4,
    filter: ['all', isLine, cls(...kinds.flatMap(k => k[0])), ['>=', ['zoom'], pick(k => k[1])], test],
    layout: { 'line-cap': level === 'road' ? 'round' : 'butt', 'line-join': 'round', 'line-sort-key': pick((k, i) => i) },
    paint: { 'line-color': pick(k => (casing ? k[4] : k[3])), 'line-width': width(casing), 'line-opacity': (sat ? 0.35 : 1) * fade },
  })));
}

export function buildStyle({ dark = false, satellite = false, saved = false, signs = true } = {}) {
  const c = dark || satellite ? DARK : LIGHT;
  const text = satellite ? '#ffffff' : c.text;
  const cityText = satellite ? '#ffffff' : c.cityText;
  const halo = satellite ? 'rgba(0,0,0,.75)' : c.halo;
  const src = l => ({ source: 'omt', 'source-layer': l });
  const label = (id, layer, extra) => ({
    id, type: 'symbol', ...src(layer), ...extra,
    layout: { 'text-field': NAME, 'text-font': ['Noto Sans Regular'], 'text-max-width': 8, ...extra.layout },
    paint: { 'text-color': text, 'text-halo-color': halo, 'text-halo-width': 1.4, ...extra.paint },
  });

  const base = satellite
    ? [{ id: 'bg', type: 'background', paint: { 'background-color': '#0b1a26' } }, { id: 'sat', type: 'raster', source: 'sat' }]
    : [
      { id: 'bg', type: 'background', paint: { 'background-color': c.land } },
      {
        id: 'landuse', type: 'fill', ...src('landuse'),
        filter: ['any', cls('residential', 'suburb', 'neighbourhood'), ['all', ['>=', ['zoom'], 12], cls('commercial', 'retail', 'hospital', 'school', 'university', 'college')]],
        layout: { 'fill-sort-key': ['match', ['get', 'class'], ['commercial', 'retail'], 1, 'hospital', 2, ['school', 'university', 'college'], 3, 0] },
        paint: { 'fill-color': ['match', ['get', 'class'], ['commercial', 'retail'], c.commercial, 'hospital', c.hospital, ['school', 'university', 'college'], c.school, c.residential], 'fill-antialias': false }, // soft colours need no smoothed edge, which would double the drawing
      },
      { id: 'landcover', type: 'fill', ...src('landcover'), paint: { 'fill-color': ['match', ['get', 'class'], 'wood', c.wood, 'grass', c.grass, 'sand', c.sand, 'ice', c.ice, 'farmland', c.residential, c.land], 'fill-antialias': false } },
      { id: 'park', type: 'fill', ...src('park'), paint: { 'fill-color': c.park, 'fill-opacity': w(1, 6, 0.35, 12, 0.65), 'fill-antialias': false } },
      { id: 'pitch', type: 'fill', ...src('landuse'), minzoom: 13, filter: cls('pitch', 'cemetery', 'stadium', 'zoo'), paint: { 'fill-color': c.grass, 'fill-antialias': false } },
      { id: 'hills', type: 'hillshade', source: 'dem', maxzoom: 13.5, paint: { 'hillshade-exaggeration': w(1, 5, 0.35, 12, 0.21, 13.5, 0), 'hillshade-shadow-color': dark ? '#07090c' : '#6b7280', 'hillshade-highlight-color': dark ? '#5a6472' : '#ffffff', 'hillshade-accent-color': dark ? '#111418' : '#9aa1ad' } },
      { id: 'water', type: 'fill', ...src('water'), filter: ['!=', ['get', 'brunnel'], 'tunnel'], paint: { 'fill-color': c.water } },
      { id: 'waterway', type: 'line', ...src('waterway'), minzoom: 8, filter: ['!=', ['get', 'brunnel'], 'tunnel'], paint: { 'line-color': c.water, 'line-width': w(1.4, 8, 0.5, 14, 2, 20, 12) } },
      { id: 'airport', type: 'fill', ...src('aeroway'), filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]], paint: { 'fill-color': c.airport } },
      { id: 'runway', type: 'line', ...src('aeroway'), filter: ['all', isLine, cls('runway', 'taxiway')], paint: { 'line-color': c.runway, 'line-width': w(1.5, 10, 1, 14, 8, 18, 60) } },
    ];

  const layers = [
    ...base,
    { id: 'path', type: 'line', ...src('transportation'), minzoom: 14, filter: ['all', isLine, cls('path', 'pedestrian')], paint: { 'line-color': c.path, 'line-width': w(1.4, 14, 0.8, 18, 3), 'line-dasharray': [2, 1.4], 'line-opacity': satellite ? 0.5 : 1 } },
    { id: 'rail', type: 'line', ...src('transportation'), minzoom: 10, filter: ['all', isLine, cls('rail', 'transit'), ['!=', ['get', 'brunnel'], 'tunnel']], paint: { 'line-color': c.rail, 'line-width': w(1.4, 10, 0.6, 16, 2.4), 'line-opacity': satellite ? 0.4 : 1 } },
    ...roads(c, satellite),
    { id: 'boundary-region', type: 'line', ...src('boundary'), minzoom: 3, filter: ['all', ['==', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': c.boundary, 'line-width': 0.8, 'line-dasharray': [3, 2], 'line-opacity': 0.7 } },
    { id: 'boundary-country', type: 'line', ...src('boundary'), filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': c.boundary, 'line-width': w(1, 2, 0.8, 8, 2.2) } },
  ];
  if (!satellite) {
    layers.push({ id: 'building', type: 'fill', ...src('building'), minzoom: 13.5, paint: { 'fill-color': c.building, 'fill-outline-color': c.buildingLine } }, {
      // Faded in by the app while the map is tilted.
      id: 'building-3d', type: 'fill-extrusion', ...src('building'), minzoom: 14, filter: ['!', ['has', 'hide_3d']],
      paint: {
        'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 4], 4, c.low, 40, c.mid, 160, c.high],
        'fill-extrusion-opacity': 0, 'fill-extrusion-opacity-transition': { duration: 600 },
        'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 14, 0, 15.5, ['coalesce', ['get', 'render_height'], 4]],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
      },
    });
  }
  layers.push(
    label('water-name', 'water_name', { layout: { 'text-font': ['Noto Sans Italic'], 'text-size': 12 }, paint: { 'text-color': satellite ? '#cfeaff' : c.waterText } }),
    label('road-name', 'transportation_name', { minzoom: 12, filter: ['!', cls('path', 'rail', 'transit')], layout: { 'symbol-placement': 'line', 'text-size': w(1, 12, 10, 18, 14), 'text-rotation-alignment': 'map' } }),
    label('road-ref', 'transportation_name', {
      minzoom: 7, filter: ['all', ['has', 'ref'], ['<=', ['coalesce', ['get', 'ref_length'], 9], 6], cls('motorway', 'trunk', 'primary')],
      layout: { 'text-field': ['get', 'ref'], 'symbol-placement': ['step', ['zoom'], 'point', 11, 'line'], 'symbol-spacing': 420, 'text-size': 10, 'text-font': ['Noto Sans Bold'], 'text-rotation-alignment': 'viewport', 'icon-image': 'shield', 'icon-text-fit': 'both', 'icon-text-fit-padding': [2, 5, 2, 5], 'icon-rotation-alignment': 'viewport' },
      paint: { 'text-color': '#ffffff', 'text-halo-width': 0 },
    }),
    label('poi', 'poi', {
      minzoom: 14,
      filter: poiFilter(signs), // tram stops are filed under railways, so their sign goes by subclass
      layout: { 'icon-image': ['concat', 'poi-', ['case', ['==', ['get', 'subclass'], 'tram_stop'], 'tram', byClass(k => k)]], 'icon-size': w(1, 14, 0.75, 18, 1), 'text-size': 11.5, 'text-anchor': 'top', 'text-offset': [0, 1.05], 'text-optional': true, 'symbol-sort-key': ['get', 'rank'], 'text-padding': 4 },
      paint: { 'text-color': satellite ? '#ffffff' : dark ? '#d3d7dc' : byClass((k, g) => darker(g.color)) },
    }),
    label('airport-name', 'aerodrome_label', { minzoom: 10, layout: { 'icon-image': 'poi-airport', 'text-anchor': 'top', 'text-offset': [0, 1.05], 'text-size': 12 } }),
    label('place-small', 'place', { minzoom: 11, maxzoom: 16, filter: cls('suburb', 'neighbourhood', 'quarter', 'hamlet', 'isolated_dwelling', 'island'), layout: { 'text-size': 12 } }),
    label('place-village', 'place', { minzoom: 9, maxzoom: 15, filter: cls('village'), layout: { 'text-size': w(1, 9, 11, 14, 15) } }),
    label('place-town', 'place', { minzoom: 7, maxzoom: 15, filter: cls('town'), layout: { 'text-size': w(1, 7, 11, 14, 18) } }),
    label('place-state', 'place', { minzoom: 4, maxzoom: 8, filter: cls('state', 'province'), layout: { 'text-size': 11.5, 'text-letter-spacing': 0.06 }, paint: { 'text-opacity': 0.75 } }),
    label('place-city', 'place', { minzoom: 3, maxzoom: 14, filter: cls('city'), layout: { 'text-size': w(1, 3, 11, 12, 22), 'text-font': ['Noto Sans Bold'], 'symbol-sort-key': ['get', 'rank'] }, paint: { 'text-color': cityText } }),
    label('place-country', 'place', { maxzoom: 8, filter: cls('country'), layout: { 'text-size': w(1, 2, 11, 7, 20), 'text-font': ['Noto Sans Bold'], 'symbol-sort-key': ['get', 'rank'] }, paint: { 'text-color': cityText } }),
  );

  return {
    version: 8,
    light: { anchor: 'viewport', color: '#ffffff', intensity: dark ? 0.28 : 0.38, position: [1.3, 210, 40] },
    sky: dark || satellite
      ? { 'sky-color': '#0d1420', 'horizon-color': '#2b3a52', 'fog-color': '#1b2230', 'sky-horizon-blend': 0.7, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.75 }
      : { 'sky-color': '#8ec5f2', 'horizon-color': '#e9f3fb', 'fog-color': '#eef2f5', 'sky-horizon-blend': 0.7, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.75 },
    glyphs: saved ? 'saved://font/{fontstack}/{range}' : 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      omt: { type: 'vector', ...(saved ? { tiles: ['saved://tile/{z}/{x}/{y}'], maxzoom: 14 } : { url: 'https://tiles.openfreemap.org/planet' }), attribution: '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> <a href="https://openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a>' },
      ...(!satellite && {
        dem: { type: 'raster-dem', encoding: 'terrarium', tileSize: 256, maxzoom: 13, tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], attribution: '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener">Terrain</a>' },
      }),
      ...(satellite && {
        sat: { type: 'raster', tileSize: 256, maxzoom: 19, tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], attribution: 'Imagery © Esri, Vantor, Earthstar Geographics and the GIS User Community' },
      }),
    },
    layers,
  };
}

const draw = (svg, size) => new Promise((resolve, reject) => {
  const img = new Image(size, size);
  img.onload = () => {
    const cv = document.createElement('canvas'); cv.width = cv.height = size;
    const x = cv.getContext('2d'); x.drawImage(img, 0, 0, size, size);
    resolve(x.getImageData(0, 0, size, size));
  };
  img.onerror = reject;
  img.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
});

let images;
export async function loadImages() {
  if (images) return images;
  const pin = (color, name) => draw(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="72" height="72"><circle cx="24" cy="24" r="21" fill="${color}" stroke="#fff" stroke-width="3"/><g transform="translate(12 12)" fill="none" stroke="#fff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">${PATHS[name]}</g></svg>`, 72);
  const jobs = [...Object.entries(POI_GROUPS), ['other', OTHER], ['airport', { color: '#5b6bd6', icon: 'plane' }]]
    .map(async ([k, g]) => [`poi-${k}`, await pin(g.color, g.icon), { pixelRatio: 3 }]);
  jobs.push((async () => ['shield', await draw('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="48" height="48"><rect x="1" y="1" width="22" height="22" rx="6" fill="#3f6fb5" stroke="#fff" stroke-width="1.5"/></svg>', 48), { pixelRatio: 2, stretchX: [[16, 32]], stretchY: [[16, 32]], content: [6, 6, 42, 42] }])());
  // Aircraft seen from above, nose to the north.
  const CRAFT = {
    jet: '<path d="M12 1.5c-.9 0-1.5 1.2-1.5 2.8v5L2 14.6v2l8.5-2.6v5l-2.6 1.9v1.5l4.1-1.2 4.1 1.2v-1.5l-2.6-1.9v-5l8.5 2.6v-2l-8.5-5.3v-5c0-1.6-.6-2.8-1.5-2.8z"/>',
    light: '<path d="M12 3c-.8 0-1.3.8-1.3 2v3.2H2.5v2.6l8.2 1v5.4l-2.9 1.3v1.6h8.4v-1.6l-2.9-1.3v-5.4l8.2-1V8.2h-8.2V5c0-1.2-.5-2-1.3-2z"/>',
    heli: '<path d="M12 4.5c-1.9 0-2.9 1.6-2.9 4s1 4.1 2 4.7V19H8.8v1.8h6.4V19h-2.3v-5.8c1-.6 2-2.3 2-4.7s-1-4-2.9-4zM4.6 2.4 12 8l7.4-5.6 1 1.3L13.4 9l7 5.3-1 1.3L12 10l-7.4 5.6-1-1.3L10.6 9l-7-5.3z"/>',
  };
  for (const [k, art] of Object.entries(CRAFT)) for (const [end, color] of [['', '#4b43c8'], ['-pick', '#f59300']])
    jobs.push(draw(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1 -1 26 26" width="96" height="96"><g fill="${color}" stroke="#fff" stroke-width="1.7" stroke-linejoin="round" paint-order="stroke">${art}</g></svg>`, 96).then(img => ['fly-' + k + end, img, { pixelRatio: 3 }]));
  images = await Promise.all(jobs);
  return images;
}
