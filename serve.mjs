// Serves Route and its shared reports: node serve.mjs, then open http://localhost:5173
// On a host, set HOST=0.0.0.0, PORT, DATA_FILE (somewhere that survives restarts) and TRUST_PROXY=1 if it sits behind a proxy.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { openReports } from './server/node.mjs';

const root = fileURLToPath(new URL('.', import.meta.url)), port = process.env.PORT || 5173;
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.apk': 'application/vnd.android.package-archive' };
// Only these are ever served. Everything else here, above all android/keys, stays private.
const PUBLIC_FILES = new Set(['index.html', 'manifest.webmanifest', 'sw.js']), PUBLIC_DIRS = new Set(['css', 'js', 'vendor', 'icons', 'website']);

const file = process.env.DATA_FILE || join(root, 'data', 'reports.db'); mkdirSync(dirname(file), { recursive: true });
const reports = openReports({ file, trustProxy: process.env.TRUST_PROXY === '1' });

/** Stands in for the Android app's Flights.java, so flights can be tried in a browser. The real website never does this. */
async function flights(req, res) {
  const m = /^\/api\/flights\/(?:((?:point|callsign|reg)\/[A-Z0-9.,/-]{2,60})|trace\/((?:full|recent)\/[0-9a-f]{6}))$/.exec(new URL(req.url, 'http://x').pathname); if (!m) return false;
  try {
    const r = await fetch((process.env.FLIGHTS || 'https://api.adsb.lol') + (m[2] ? '/1/trace/' + m[2] : '/v2/' + m[1]), { headers: { 'User-Agent': 'Route/dev' }, signal: AbortSignal.timeout(20000) }), h = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
    for (const [to, from] of [['X-Left', 'x-ratelimit-remaining'], ['Retry-After', 'retry-after']]) if (r.headers.get(from)) h[to] = r.headers.get(from);
    res.writeHead(r.status, h).end(Buffer.from(await r.arrayBuffer()));
  } catch { res.writeHead(504).end(); }
  return true;
}

createServer(async (req, res) => {
  if (await flights(req, res)) return;
  if (await reports.handle(req, res)) return;
  try {
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path === '/live') path = '/website/live.html'; else if (path.startsWith('/live/')) path = '/website' + path; // the page people open from a shared trip
    const file = normalize(join(root, path.endsWith('/') ? path + 'index.html' : path));
    const inside = relative(root, file).split(sep);
    if (!(inside.length > 1 ? PUBLIC_DIRS : PUBLIC_FILES).has(inside[0]) || !types[extname(file)]) throw 0;
    const data = await readFile(file); // read first: a missing file must reach the 404 below with no headers sent
    res.writeHead(200, { 'Content-Type': types[extname(file)], 'Cache-Control': 'no-cache' }).end(data);
  } catch { res.writeHead(404).end('Not found'); }
}).listen(port, process.env.HOST || '127.0.0.1', () => console.log(`Route is running at http://localhost:${port}`));
