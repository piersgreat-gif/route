"""Matches each measured road to its OpenStreetMap edge, using the same routing server the app uses.

Usage: python match.py <data_dir>. Sends one request a second, in line with the server's fair-use limit,
so it takes about ten minutes. It saves as it goes and resumes if stopped.
"""
import json, random, sys, time, urllib.request
from pathlib import Path

d = Path(sys.argv[1])
roads = {}
for f in ("nyc", "chicago", "england"):
    for r in json.loads((d / f"{f}.json").read_text()):
        roads.setdefault(r[0], (r[1], r[2], r[3]))
# Chicago has five times as many roads as the others, so take a fair-sized random sample of it.
chi = sorted(k for k in roads if k.startswith("chi-"))
keep = set(random.Random(3).sample(chi, min(260, len(chi))))
roads = {k: v for k, v in roads.items() if not k.startswith("chi-") or k in keep}


def ask(path, body):
    t = time.time()
    try:
        req = urllib.request.Request("https://valhalla1.openstreetmap.de/" + path, json.dumps(body).encode(), {"User-Agent": "route-training/1.0"})
        return json.loads(urllib.request.urlopen(req, timeout=40).read())
    except Exception as e:
        print(path, "failed", e, flush=True)
    finally:
        time.sleep(max(0, 1.1 - (time.time() - t)))


done = d / "edges.json"
edges = json.loads(done.read_text()) if done.exists() else {}
todo = [k for k in roads if k not in edges]
shapes = {}
for i in range(0, len(todo), 40):
    ids = todo[i:i + 40]
    res = ask("locate", {"locations": [{"lat": roads[k][0], "lon": roads[k][1], "radius": 30} for k in ids], "costing": "auto", "verbose": True}) or []
    for k, loc in zip(ids, res):
        best = None
        for e in loc.get("edges") or []:
            turn = abs((e["heading"] - roads[k][2] + 180) % 360 - 180)
            score = e["distance"] + turn / 3
            if e["distance"] <= 30 and turn <= 50 and (best is None or score < best[0]):
                best = (score, e["edge_info"]["shape"], e["edge"]["forward"])
        if best:
            shapes[k] = best[1:]
        else:
            edges[k] = None


def decode(s):
    out, i, p = [], 0, [0, 0]
    while i < len(s):
        for j in (0, 1):
            r = sh = 0
            while True:
                b = ord(s[i]) - 63
                i += 1
                r |= (b & 31) << sh
                sh += 5
                if b < 32:
                    break
            p[j] += ~(r >> 1) if r & 1 else r >> 1
        out.append({"lat": p[0] / 1e6, "lon": p[1] / 1e6})
    return out


ATTR = ["edge.speed", "edge.speed_limit", "edge.road_class", "edge.density", "edge.use", "edge.length"]
for n, (k, (shape, forward)) in enumerate(shapes.items()):
    pts = decode(shape)
    res = ask("trace_attributes", {"shape": pts if forward else pts[::-1], "costing": "auto", "shape_match": "walk_or_snap", "units": "kilometers",
                                   "filters": {"attributes": ATTR, "action": "include"}})
    if res and res.get("edges"):
        e = max(res["edges"], key=lambda x: x["length"])
        edges[k] = {"cls": e["road_class"], "use": e["use"], "density": e.get("density", 0), "speed": e["speed"], "limit": e.get("speed_limit") or 0}
    if n % 25 == 0:
        done.write_text(json.dumps(edges))
        print(f"{n}/{len(shapes)}", flush=True)
done.write_text(json.dumps(edges))
print(f"{len(edges)}/{len(roads)} roads checked, {sum(1 for v in edges.values() if v)} matched")
