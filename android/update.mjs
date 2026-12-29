// Makes a signed over-the-air update from the app's own files, ready to upload with the website.
//   node android/update.mjs <build> <needs>
// build: this version's number, higher than every one before it (apps and updates share the same count).
// needs: the oldest installed app that can run it. Raise it when the web files rely on something new in MainActivity.java.
//   node android/update.mjs key    prints the public key, making the pair the first time
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = process.env.ROUTE_ROOT || join(import.meta.dirname, '..'), keys = process.env.ROUTE_KEYS || join(import.meta.dirname, 'keys'), out = process.env.ROUTE_OUT || join(root, 'website', 'updates');
const LIVE = ['js/map-style.js', 'js/icons.js', 'vendor/maplibre-gl.mjs', 'vendor/maplibre-gl-worker.mjs', 'vendor/maplibre-gl.css', 'vendor/maplibre-LICENSE.txt', 'vendor/lucide-LICENSE.txt'];
const keyFile = join(keys, 'updates.pem');
if (!existsSync(keyFile)) {
  mkdirSync(keys, { recursive: true });
  writeFileSync(keyFile, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
}
const key = createPrivateKey(readFileSync(keyFile));

if (process.argv[2] === 'key') console.log(createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64'));
else {
  const [build, needs] = process.argv.slice(2).map(Number);
  if (!Number.isInteger(build) || !Number.isInteger(needs) || build < 1 || needs < 1 || needs > build) throw new Error('Usage: node android/update.mjs <build> <needs>');
  const latest = join(out, 'latest.txt');
  if (existsSync(latest)) {
    const was = +/^build=(\d+)$/m.exec(Buffer.from(readFileSync(latest, 'utf8').split(/\s/)[0], 'base64').toString())[1];
    if (build <= was) throw new Error(`Build ${was} is already out, so phones would ignore ${build}. Use ${was + 1} or higher.`);
  }
  const list = p => (statSync(join(root, p)).isDirectory() ? readdirSync(join(root, p)).flatMap(f => list(p + '/' + f)) : [p]);
  const files = ['index.html', 'manifest.webmanifest', 'css', 'js', 'vendor', 'icons'].flatMap(list);
  const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; }, u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const bundle = gzipSync(Buffer.concat([u32(files.length), ...files.flatMap(f => { const d = readFileSync(join(root, f)); return [u16(f.length), Buffer.from(f), u32(d.length), d]; })]), { level: 9 });
  // The page for following a shared trip draws its map with the app's own files.
  if (!process.env.ROUTE_OUT) { const to = join(root, 'website', 'live'); mkdirSync(to, { recursive: true }); for (const f of LIVE) copyFileSync(join(root, f), join(to, f.split('/')[1])); }
  const note = Buffer.from(`build=${build}\nneeds=${needs}\nsha256=${createHash('sha256').update(bundle).digest('base64')}\n`);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `route-${build}.bin`), bundle);
  writeFileSync(latest, note.toString('base64') + '\n' + sign('sha256', note, key).toString('base64') + '\n'); // last, so it never points at a missing file
  console.log(`Update ${build} is in ${out} (${files.length} files, ${(bundle.length / 1024).toFixed(0)} KB). Upload the website folder to send it out.`);
}
