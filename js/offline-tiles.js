// Reads the vector tiles the map is drawn from, so a saved area can also be searched and routed on.

/** Decodes the named layers of a tile: { layer: [{ type, props, geom }] }. Coordinates are tile units, 0 to extent. */
export function readTile(buf, wanted) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf), dv = new DataView(b.buffer, b.byteOffset, b.byteLength), text = new TextDecoder();
  let p = 0;
  const int = () => { let r = 0, m = 1, c; do { c = b[p++]; r += (c & 127) * m; m *= 128; } while (c > 127); return r; };
  const skip = w => { if (w === 0) int(); else if (w === 1) p += 8; else if (w === 2) { const n = int(); p += n; } else if (w === 5) p += 4; else throw new Error('Bad tile'); };
  const str = () => { const n = int(), s = text.decode(b.subarray(p, p + n)); p += n; return s; };
  const each = (end, f) => { while (p < end) { const t = int(); f(t >> 3, t & 7); } };
  const zig = n => (n % 2 ? -(n + 1) / 2 : n / 2);
  const value = () => {
    let v; const n = int();
    each(p + n, (f, w) => {
      if (f === 1) v = str(); else if (f === 2) { v = dv.getFloat32(p, true); p += 4; } else if (f === 3) { v = dv.getFloat64(p, true); p += 8; }
      else if (f === 4 || f === 5) v = int(); else if (f === 6) v = zig(int()); else if (f === 7) v = !!int(); else skip(w);
    });
    return v;
  };
  const shape = (at, end) => {
    const keep = p, parts = []; let x = 0, y = 0, line; p = at;
    while (p < end) {
      const c = int(), op = c & 7; let n = c >> 3;
      if (op === 7) { if (line) line.push([line[0][0], line[0][1]]); continue; }
      while (n--) { x += zig(int()); y += zig(int()); if (op === 1) parts.push(line = []); line.push([x, y]); }
    }
    p = keep; return parts;
  };
  const out = {};
  each(b.length, (f, w) => {
    if (f !== 3) return skip(w);
    const size = int(), end = p + size, keys = [], vals = [], feats = []; let name = '', extent = 4096;
    each(end, (g, v) => {
      if (g === 1) name = str(); else if (g === 5) extent = int(); else if (g === 3) keys.push(str()); else if (g === 4) vals.push(value());
      else if (g === 2) { const n = int(); feats.push([p, p + n]); p += n; } else skip(v);
    });
    if (wanted.includes(name)) out[name] = feats.map(([at, to]) => {
      let type = 0, geom = []; const props = {}; p = at;
      each(to, (g, v) => {
        if (g === 2) { const n = int(), e = p + n; while (p < e) { const k = keys[int()]; props[k] = vals[int()]; } } else if (g === 3) type = int();
        else if (g === 4) { const n = int(); geom = shape(p, p + n); p += n; } else skip(v);
      });
      return { type, props, geom, extent };
    });
    p = end;
  });
  return out;
}

export const tileX = (lon, z) => (lon + 180) / 360 * 2 ** z;
export const tileY = (lat, z) => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z;
export const lonOf = (x, z) => x / 2 ** z * 360 - 180;
export const latOf = (y, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) * 180 / Math.PI;
