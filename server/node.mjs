// Runs the shared reports on an ordinary computer, for testing with serve.mjs.
import { DatabaseSync } from 'node:sqlite';
import { createReports } from './reports.mjs';
import { createLive } from './live.mjs';

export function openReports({ file = ':memory:', now, trustProxy = false } = {}) {
  const sql = new DatabaseSync(file), db = { exec: s => sql.exec(s), all: (s, ...v) => sql.prepare(s).all(...v), run: (s, ...v) => { sql.prepare(s).run(...v); } };
  const r = createReports({ db, now }), live = createLive({ now }), timer = setInterval(r.tidy, 600e3); timer.unref();
  /** Answers /api/ requests. Returns false for anything else. */
  async function handle(req, res) {
    if (!new URL(req.url, 'http://x').pathname.startsWith('/api/')) return false;
    let text = ''; for await (const c of req) { text += c; if (text.length > 2001) break; }
    const ip = (trustProxy && req.headers['x-forwarded-for']?.split(',').pop().trim()) || req.socket.remoteAddress || '';
    const { status, out } = (req.url.startsWith('/api/live') ? live : r).answer({ method: req.method, url: req.url, type: req.headers['content-type'], text, ip });
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(out));
    return true;
  }
  return { ...r, handle, close: () => { clearInterval(timer); sql.close(); } };
}
