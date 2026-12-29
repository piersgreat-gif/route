// Where saved areas live on the phone. Shared by the page and its worker.
let opening;
export const db = () => (opening ||= new Promise((ok, no) => {
  const r = indexedDB.open('route-offline', 1);
  r.onupgradeneeded = () => ['areas', 'graphs', 'tiles', 'files'].forEach(s => r.result.createObjectStore(s));
  r.onsuccess = () => ok(r.result); r.onerror = () => { opening = null; no(r.error); };
}));
const done = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
export const get = async (s, k) => done((await db()).transaction(s).objectStore(s).get(k));
export const all = async s => done((await db()).transaction(s).objectStore(s).getAll());
const finished = t => new Promise((ok, no) => { t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error || new Error('Storage is full')); }); // only settled once it's really on the phone
export const put = async (s, k, v) => { const t = (await db()).transaction(s, 'readwrite'); t.objectStore(s).put(v, k); return finished(t); };
export const drop = async (s, keys) => { const t = (await db()).transaction(s, 'readwrite'); keys.forEach(k => t.objectStore(s).delete(k)); return finished(t); };
const through = (data, by) => new Response(new Blob([data]).stream().pipeThrough(by)).arrayBuffer();
export const zip = data => through(data, new CompressionStream('gzip'));
export const unzip = data => through(data, new DecompressionStream('gzip'));
