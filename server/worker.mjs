// Shared reports and live arrival sharing on Cloudflare. The website's own files are served before this runs; only /api/ reaches it.
import { DurableObject } from 'cloudflare:workers';
import { createReports } from './reports.mjs';
import { createLive } from './live.mjs';

const APP = 'https://appassets.androidplatform.net'; // where the Android app's pages run from
const allow = origin => (origin === APP ? { 'Access-Control-Allow-Origin': APP, Vary: 'Origin' } : {});

export class Reports extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    this.reports = createReports({ db: { exec: s => { sql.exec(s); }, all: (s, ...v) => sql.exec(s, ...v).toArray(), run: (s, ...v) => { sql.exec(s, ...v); } } });
  }
  live = createLive(); // in this object's memory only, never its storage
  async answer(req) {
    if (req.url.startsWith('/api/live')) { const r = this.live.answer(req); this.stayAwake(); return r; }
    const r = this.reports.answer(req);
    if (req.method === 'POST' && (await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 3600e3);
    return r;
  }
  /** Cloudflare clears this object's memory after about ten quiet seconds unless a timer is running, so one runs while a trip is shared. */
  stayAwake() {
    if (this.timer || !this.live.size()) return;
    this.timer = setInterval(() => { this.live.tidy(); if (!this.live.size()) { clearInterval(this.timer); this.timer = null; } }, 20e3);
  }
  async alarm() { if (this.reports.tidy()) await this.ctx.storage.setAlarm(Date.now() + 3600e3); } // old reports go even when nobody is asking
}

export default {
  async fetch(req, env) {
    const u = new URL(req.url), cors = allow(req.headers.get('Origin'));
    if (!u.pathname.startsWith('/api/')) return new Response('Not found', { status: 404 });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' } });
    if (+req.headers.get('Content-Length') > 4000) return Response.json({ error: 'Too big' }, { status: 413, headers: cors });
    const text = req.method === 'POST' ? await req.text() : '';
    const { status, out } = await env.REPORTS.get(env.REPORTS.idFromName('all')).answer({ method: req.method, url: u.pathname + u.search, type: req.headers.get('Content-Type'), text, ip: req.headers.get('CF-Connecting-IP') || '' });
    return Response.json(out, { status, headers: { ...cors, 'Cache-Control': 'no-store' } });
  },
};
