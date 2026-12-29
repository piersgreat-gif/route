"""Council borders, and how fast the router thinks local A roads are in each council. Usage: python fetch_councils.py <dir>

The router is asked once a second, in line with its fair-use limit. Progress is saved, so it can be stopped and resumed.
"""
import json, math, random, sys, time, urllib.parse, urllib.request
from pathlib import Path

d, T0, LIMIT = Path(sys.argv[1]), time.time(), 560
UA = {"User-Agent": "route-training/1.0", "Content-Type": "application/json"}


def get(url, body=None, timeout=60):
    try:
        return json.loads(urllib.request.urlopen(urllib.request.Request(url, json.dumps(body).encode() if body else None, UA), timeout=timeout).read())
    except Exception as e:
        print("  failed", url[:90], str(e)[:80], flush=True)


f = d / "borders.json"
if not f.exists():
    root = "https://services1.arcgis.com/ESMARspQHYMw9BZ9/arcgis/rest/services"
    names = [s["name"] for s in get(root + "?f=json")["services"] if s["name"].startswith("Counties_and_Unitary_Authorities_") and "UK_BUC" in s["name"]]
    name = sorted(names, key=lambda n: n.split("_Boundaries")[0][-4:])[-1]
    print("borders from", name, flush=True)
    feats, n = [], 0
    while True:
        r = get(f"{root}/{name}/FeatureServer/0/query?" + urllib.parse.urlencode({"where": "1=1", "outFields": "*", "outSR": 4326, "f": "geojson", "geometryPrecision": 4, "resultOffset": n, "resultRecordCount": 50}))
        got = (r or {}).get("features", [])
        feats += got; n += len(got)
        if len(got) < 50:
            break
    f.write_text(json.dumps(feats))
B = json.loads(f.read_text())
code = lambda p: next(v for k, v in p.items() if k.upper().startswith("CTYUA") and k.upper().endswith("CD"))
print(len(B), "councils", flush=True)

out = d / "router.json"
done = json.loads(out.read_text()) if out.exists() else {}
rnd = random.Random(11)


def inside(pt, geom):
    hit = False
    for poly in ([geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]):
        for ring in poly:
            for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
                if (y1 > pt[1]) != (y2 > pt[1]) and pt[0] < (x2 - x1) * (pt[1] - y1) / (y2 - y1) + x1:
                    hit = not hit
    return hit


pf = d / "points.json"
if not pf.exists():  # official counting points on local A roads, which show where each road runs
    pts, n = [], 1
    while True:
        r = get(f"https://roadtraffic.dft.gov.uk/api/count-points?page[size]=250&page[number]={n}&filter[road_type]=Major")
        pts += [[x["road_name"], float(x["longitude"]), float(x["latitude"])] for x in r["data"] if x["road_category"] == "PA"]
        if n >= r["last_page"]:
            break
        n += 1
    pf.write_text(json.dumps(pts))
P = json.loads(pf.read_text())
print(len(P), "points on local A roads", flush=True)
flat = lambda a, b: math.hypot((a[1] - b[1]) * 68, (a[2] - b[2]) * 111.2)
english = [x for x in B if code(x["properties"]).startswith("E")]
for x in english:
    k = code(x["properties"])
    if k in done:
        continue
    if time.time() - T0 > LIMIT:
        break
    mine, pairs = [q for q in P if inside(q[1:], x["geometry"])], []
    rnd.shuffle(mine)
    for q in mine:
        near = [z for z in mine if z[0] == q[0] and 1 < flat(z, q) < 6]
        if near and len(pairs) < 10:
            pairs.append((q, min(near, key=lambda z: flat(z, q))))
    if len(pairs) < 3:
        continue
    t, at = time.time(), lambda z: {"lat": z[2], "lon": z[1]}
    r = get("https://valhalla1.openstreetmap.de/sources_to_targets", {"sources": [at(a) for a, _ in pairs], "targets": [at(b) for _, b in pairs], "costing": "auto", "units": "kilometers"})
    m = s = n = 0
    for i, (a, b) in enumerate(pairs):
        c = r["sources_to_targets"][i][i] if r else {}
        if c.get("time") and c["distance"] < 1.35 * flat(a, b):  # skip any that wandered off the road
            m += c["distance"] * 1000; s += c["time"]; n += 1
    if n >= 3:
        done[k] = [round(m), s]
    out.write_text(json.dumps(done))
    time.sleep(max(0, 1.2 - (time.time() - t)))
print(len(done), "councils timed", f"{time.time() - T0:.0f}s")
