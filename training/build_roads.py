"""Builds js/traffic-roads.json: what each measured road usually does, hour by hour. Usage: python build_roads.py <dir> <old_dir> <test|build>

One line per sensor: position, direction of travel, road type and the typical speed for every hour of a normal
weekday, Friday, Saturday and Sunday. Typical means the middle day, so one bad crash doesn't count as a pattern.
"""
import json, sys
from collections import defaultdict
from pathlib import Path
import numpy as np

d, old, mode = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
KIND = lambda w: 0 if w <= 3 else w - 3
RUSH = (7, 8, 16, 17, 18)


def england(period="june"):
    out = {}
    for s, la, lo, hd, road, day, w, h, v, n in json.loads((d / f"england_{period}.json").read_text()):
        if 5 < v < 150:
            out.setdefault("e" + s, dict(at=(la, lo), head=hd, cls=road, rows=[]))["rows"].append((day, w, h, v))
    return out


def city(name):
    out, seen = {}, defaultdict(int)
    for i, la, lo, hd, w, h, v, n in json.loads((old / f"{name}.json").read_text()):
        if 3 < v < 150:
            seen[i, w, h] += 1  # no date in this file, but each weekday's rows are in date order
            out.setdefault(i, dict(at=(la, lo), head=round(hd), cls="M" if name == "nyc" else "A", rows=[]))["rows"].append((seen[i, w, h], w, h, v))
    return out


def smooth(a, n):
    """Leans on the hours either side where there are only a few days to go on."""
    k = 1 / (1 + n)
    return (1 - k) * a + k * (np.roll(a, 1) + np.roll(a, -1)) / 2


def profile(rows):
    """Typical speed for 4 kinds of day x 24 hours, or None when there isn't enough."""
    g = defaultdict(list)
    for _, w, h, v in rows:
        g[KIND(w), h].append(v)
    wk = np.array([np.median(g[0, h] + g[1, h]) if g[0, h] + g[1, h] else np.nan for h in range(24)])
    if np.isfinite(wk).sum() < 20:
        return None
    wk = np.where(np.isfinite(wk), wk, np.nanmedian(wk)); a = np.zeros((4, 24))
    for k in range(4):
        base = wk if k < 2 else np.array([np.median(g[2, h] + g[3, h]) if g[2, h] + g[3, h] else np.nan for h in range(24)])
        base = np.where(np.isfinite(base), base, wk)
        for h in range(24):
            v = g[k, h]
            a[k, h] = (len(v) * np.median(v) + 2 * base[h]) / (len(v) + 2) if v else base[h]
        a[k] = smooth(a[k], min(len(g[k, h]) for h in range(24)) + 1)
    return a


def test(S, split, name, other=None):
    acc = defaultdict(list)
    for i, s in S.items():
        if other is not None and i not in other: continue
        late = other[i]["rows"] if other is not None else None
        days = sorted({r[0] for r in s["rows"]}); cut = split(days) if split else None
        tr = s["rows"] if other else [r for r in s["rows"] if r[0] < cut]
        te = late if other else [r for r in s["rows"] if r[0] >= cut]
        a = profile(tr)
        if a is None or len(te) < 60: continue
        flat = np.median([r[3] for r in tr])
        for label, f in (("one speed all day", lambda w, h: flat), ("this road's pattern", lambda w, h: a[KIND(w), h])):
            e = np.array([(abs(v / f(w, h) - 1), w < 5 and h in RUSH, w > 4) for _, w, h, v in te])
            acc[label].append([e[:, 0].mean(), e[e[:, 1] == 1, 0].mean() if e[:, 1].any() else np.nan, e[e[:, 2] == 1, 0].mean() if e[:, 2].any() else np.nan])
    print(name)
    for label, v in acc.items():
        print(f"   {label:20} roads {len(v)}: any {100*np.nanmean(v,0)[0]:.1f}%  weekday rush {100*np.nanmean(v,0)[1]:.1f}%  weekend {100*np.nanmean(v,0)[2]:.1f}%")


def build():
    zones = [("England", "Europe/London", england()), ("New York", "America/New_York", city("nyc")), ("Chicago", "America/Chicago", city("chicago"))]
    out = []
    for name, tz, S in zones:
        rows = []
        for s in S.values():
            a = profile(s["rows"])
            if a is not None:  # one character per hour, 1.5 km/h steps
                rows.append([round(s["at"][0], 5), round(s["at"][1], 5), int(s["head"]) % 360, s["cls"], "".join(chr(35 + min(85, max(1, round(x / 1.5)))) for x in a.ravel())])
        rows.sort(key=lambda r: (r[0], r[1])); out.append({"name": name, "tz": tz, "roads": rows}); print(name, len(rows), "roads")
    p = Path(__file__).parent.parent / "js" / "traffic-roads.json"
    p.write_text(json.dumps(out, separators=(",", ":"))); print(p.stat().st_size // 1024, "KB")


if mode == "test":
    mid = lambda days: days[len(days) // 2]
    test(england(), mid, "England: one week in June predicts the next")
    if (d / "england_march.json").exists(): test(england(), None, "England: June predicts March", england("march"))
    test(city("chicago"), mid, "Chicago"); test(city("nyc"), mid, "New York")
else:
    build()
