"""Local A roads in Britain: how much time each council's roads lose to traffic, and when. Usage: python areas.py <dir> <test|build>

Each council's delay was measured by the Department for Transport. The one thing learned here is how to turn it into
a correction to the router's own time, and that is tested on councils left out of the learning.
"""
import io, json, math, re, sys, urllib.request, zipfile
import xml.etree.ElementTree as E
from pathlib import Path
import numpy as np

d, mode = Path(sys.argv[1]), sys.argv[2]

# ---------- government tables ----------
def sheet(f, name):
    T, X = "{urn:oasis:names:tc:opendocument:xmlns:table:1.0}", "{urn:oasis:names:tc:opendocument:xmlns:text:1.0}"
    p = d / f
    if not p.exists():
        at = json.loads(urllib.request.urlopen("https://www.gov.uk/api/content/government/statistical-data-sets/average-speed-delay-and-reliability-of-travel-times-cgn").read())["details"]["attachments"]
        p.write_bytes(urllib.request.urlopen(next(a["url"] for a in at if a["url"].endswith(f))).read())
    rows = []
    for t in E.fromstring(zipfile.ZipFile(p).read("content.xml")).iter(T + "table"):
        if t.get(T + "name").upper().replace(" ", "") == name:
            for tr in t.iter(T + "table-row"):
                row = []
                for c in tr:
                    if c.tag in (T + "table-cell", T + "covered-table-cell"):
                        row += [" ".join("".join(q.itertext()) for q in c.iter(X + "p"))] * min(int(c.get(T + "number-columns-repeated", "1")), 60)
                rows.append(row)
    return rows


def num(x):
    try: return float(x)
    except ValueError: return None


# ---------- local A roads ----------
def councils():
    """Each council's measured pace and delay in 2025, in seconds a mile, beside what the router assumes there."""
    val = lambda r: next((v for v in (num(x) for x in reversed(r[2:9])) if v is not None), None)  # the latest year published
    D = {r[1]: (r[0], val(r)) for r in sheet("cgn0504.ods", "CGN0504D") if len(r) > 6 and re.match(r"E\d{8}", r[1])}
    M = {r[1]: val(r) for r in sheet("cgn0503.ods", "CGN0503D") if len(r) > 6 and re.match(r"E\d{8}", r[1])}
    R = json.loads((d / "router.json").read_text())
    out = [(k, D[k][0], 3600 / M[k], D[k][1], R[k][1] / R[k][0] * 1609.344, R[k][0]) for k in D if k in R and M.get(k) and D[k][1]]
    return out, D, M


def periods():
    """National weekday delay in the morning, midday, evening and night as a share of the all-day figure, latest twelve months."""
    rows = sheet("cgn0504.ods", "CGN0504A"); head = next(r for r in rows if r and r[0] == "Month")
    last = [r for r in rows if num(r[1] if len(r) > 1 else "") is not None][-12:]
    m = lambda i: np.mean([num(r[i]) for r in last])
    print("  months", last[0][0], "to", last[-1][0], [h[:24] for h in head[1:8]])
    return [m(4) / m(1), m(5) / m(1), m(6) / m(1), m(7) / m(1)]


def local():
    C, D, M = councils(); pace, delay, router, metres = (np.array([c[i] for c in C], float) for i in (2, 3, 4, 5))
    ratio, x = pace / router, delay / (pace - delay)
    print(f"LOCAL A ROADS: {len(C)} councils with both figures; router pace / measured pace", np.round(np.quantile(1 / ratio, [.1, .5, .9]), 2))
    f = np.random.default_rng(4).permutation(len(C)) % 5; A, B, w = np.zeros(len(C)), np.zeros(len(C)), np.sqrt(metres)
    for k in range(5):
        tr, te = f != k, f == k
        A[te] = np.polyval(np.polyfit(x[tr], ratio[tr], 1, w=w[tr]), x[te]); B[te] = np.average(ratio[tr], weights=w[tr])
    e = lambda q: round(float(100 * np.mean(np.abs(router * q / pace - 1))), 1)
    print(f"  error in all-day travel time on unseen councils: router alone {e(1)}%, one fixed correction {e(B)}%, using the council's delay {e(A)}%")
    fit = np.polyfit(x, ratio, 1, w=w); print("  multiplier =", np.round(fit, 3), "x delay share; period shares", np.round(periods(), 2))
    for k, n, a, b, r, _ in C:
        if n.startswith(("Lambeth", "Croydon", "Devon", "Cornwall", "Bristol", "Southwark", "Plymouth", "Somerset")): print(f"    {n:22} {3600/a:.1f} mph, delay {b:.0f} s/mile, router thinks {3600/r:.1f} mph")
    return fit, D, M


def thin(ring, tol=0.004):
    """Fewer border points, never more than about 400 m out."""
    if len(ring) < 5:
        return ring
    keep, todo = {0, len(ring) - 1, len(ring) // 2}, [(0, len(ring) // 2), (len(ring) // 2, len(ring) - 1)]
    while todo:
        a, b = todo.pop(); (x1, y1), (x2, y2) = ring[a], ring[b]; L = math.hypot(x2 - x1, y2 - y1) or 1e-9; far, at = 0, None
        for i in range(a + 1, b):
            e = abs((x2 - x1) * (y1 - ring[i][1]) - (x1 - ring[i][0]) * (y2 - y1)) / L
            if e > far: far, at = e, i
        if far > tol: keep.add(at); todo += [(a, at), (at, b)]
    return [ring[i] for i in sorted(keep)]


def build(fit, D):
    nation = {}
    for r in sheet("cgn0506.ods", "CGN0506B"):  # Wales and Scotland are only published as a whole
        if len(r) > 3 and r[1] in ("Wales", "Scotland") and num(r[3]) is not None: nation.setdefault(r[1], []).append(num(r[3]))
    speed = {}
    for r in sheet("cgn0505.ods", "CGN0505B"):
        if len(r) > 3 and r[1] in ("Wales", "Scotland") and num(r[3]) is not None: speed.setdefault(r[1], []).append(num(r[3]))
    _, _, M = councils(); out = []
    for x in json.loads((d / "borders.json").read_text()):
        p = x["properties"]; k = next(v for a, v in p.items() if a.upper().startswith("CTYUA") and a.upper().endswith("CD"))
        if k in D and D[k][1] and M.get(k): name, delay, mph = D[k][0], D[k][1], M[k]
        elif k[0] in "WS": name = "Wales" if k[0] == "W" else "Scotland"; delay, mph = np.mean(nation[name][-12:]), np.mean(speed[name][-12:])
        else: continue
        g = x["geometry"]; rings = [thin(r) for poly in ([g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]) for r in poly]
        rings = [r for r in rings if len(r) > 3]; pts = [q for r in rings for q in r]
        out.append(dict(name=name, delay=round(float(delay / (3600 / mph - delay)), 3), **({"city": 1} if k.startswith("E09") else {}),
                        box=[round(f(q[i] for q in pts), 3) for f, i in ((min, 0), (min, 1), (max, 0), (max, 1))], rings=[[round(c, 3) for q in r for c in q] for r in rings]))
    s = periods(); f = Path(__file__).parent.parent / "js" / "traffic-areas.json"
    f.write_text(json.dumps(dict(base=round(fit[1], 4), slope=round(fit[0], 4), morning=round(s[0], 3), midday=round(s[1], 3), evening=round(s[2], 3), night=round(s[3], 3), list=out), separators=(",", ":")))
    print(len(out), "areas", f.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    fit, D, M = local()
    if mode == "build": build(fit, D)
