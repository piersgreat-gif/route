"""Collects real measured road speeds. Usage: python fetch.py <nyc|chicago|england> <out_dir>

Output rows: road id, lat, lon, heading, local day of week (0 = Monday), hour, mean speed km/h, sample count.
"""
import json, math, random, sys, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path

MI = 1.609344


def get(url, timeout=100, tries=2):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "route-training/1.0"}), timeout=timeout) as r:
                body = r.read()
                return json.loads(body) if body else None
        except Exception as e:
            err = e
            time.sleep(1.5)
    print("  failed:", url[:110], err, flush=True)
    return None


def soql(host, ds, **q):
    return get(f"https://{host}/resource/{ds}.json?" + urllib.parse.urlencode({"$" + k: v for k, v in q.items()}))


def bearing(a, b):
    dy, dx = b[0] - a[0], (b[1] - a[1]) * math.cos(math.radians(a[0]))
    return math.degrees(math.atan2(dx, dy)) % 360


def nyc():
    # Whole days, spread over seven weeks so every weekday appears several times.
    first = date(2026, 10, 19)
    days = [first + timedelta(days=i) for i in range(0, 49) if (i * 3) % 7 in (0, 1, 2, 3, 4, 5, 6)][::2]

    def one(d):
        return d, soql("data.cityofnewyork.us", "i4gi-tjb9", select="link_id,date_extract_hh(data_as_of) as h,avg(speed::number) as s,count(*) as n",
                       where=f"data_as_of between '{d}T00:00:00' and '{d}T23:59:59' and speed::number > 0", group="link_id,h", limit=50000)
    pts = soql("data.cityofnewyork.us", "i4gi-tjb9", select="link_id,max(link_points) as p", where="data_as_of > '2026-12-08T00:00:00'", group="link_id", limit=1000) or []
    geo = {}
    for r in pts:
        c = []
        for t in r.get("p", "").split():
            try:
                y, x = map(float, t.split(","))
                if 40 < y < 41.2 and -74.6 < x < -73.4:
                    c.append((y, x))
            except ValueError:
                pass
        if len(c) >= 3:
            m = len(c) // 2
            geo[r["link_id"]] = (*c[m], bearing(c[m - 1], c[m]))
    rows = []
    with ThreadPoolExecutor(4) as ex:
        for d, res in ex.map(one, days):
            for r in res or []:
                if r["link_id"] in geo:
                    rows.append(["nyc-" + r["link_id"], *geo[r["link_id"]], d.weekday(), int(r["h"]), float(r["s"]) * MI, int(r["n"])])
    return rows


def chicago():
    first = date(2026, 3, 9)
    days = [first + timedelta(days=i) for i in range(0, 49, 2)]

    def one(d):
        return d, soql("data.cityofchicago.org", "4g9f-3jbs", select="segment_id,hour,avg(speed) as s,count(*) as n,max(start_latitude) as a,max(start_longitude) as b,max(end_latitude) as c,max(end_longitude) as d",
                       where=f"time between '{d}T00:00:00' and '{d}T23:59:59' and speed > 0", group="segment_id,hour", limit=50000)
    rows = []
    with ThreadPoolExecutor(4) as ex:
        for d, res in ex.map(one, days):
            for r in res or []:
                a, b = (float(r["a"]), float(r["b"])), (float(r["c"]), float(r["d"]))
                rows.append(["chi-" + r["segment_id"], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, bearing(a, b), d.weekday(), int(r["hour"]), float(r["s"]) * MI, int(r["n"])])
    return rows


HEAD = {"north": 0, "east": 90, "south": 180, "west": 270}


def england():
    sites = [s for s in get("https://webtris.nationalhighways.co.uk/api/v1.0/sites")["sites"] if s["Status"] == "Active"]
    random.Random(7).shuffle(sites)
    base = "https://webtris.nationalhighways.co.uk/api/v1.0/reports/daily?"

    def one(s):
        h = next((v for k, v in HEAD.items() if k + "bound" in s["Description"].lower()), None)
        if h is None:
            return []
        for start, end in (("02112026", "15112026"), ("07092026", "20092026"), ("01062026", "14062026")):
            r = get(base + urllib.parse.urlencode({"sites": s["Id"], "start_date": start, "end_date": end, "page": 1, "page_size": 1500}), 40, 1)
            if r and r.get("Rows"):
                break
        else:
            return []
        acc = {}
        for x in r["Rows"]:
            try:
                v, n = float(x["Avg mph"]), int(x["Total Volume"])
            except (ValueError, TypeError):
                continue
            if v > 0 and n > 0:
                y, m, d = map(int, x["Report Date"][:10].split("-"))
                k = (date(y, m, d).weekday(), int(x["Time Period Ending"][:2]), x["Report Date"][:10])
                a = acc.setdefault(k, [0, 0])
                a[0] += n / v  # vehicle-weighted harmonic mean, so the result reflects travel time
                a[1] += n
        return [["eng-" + s["Id"], s["Latitude"], s["Longitude"], h, k[0], k[1], a[1] / a[0] * MI, a[1]] for k, a in acc.items()]
    rows, used, t0 = [], 0, time.time()
    with ThreadPoolExecutor(6) as ex:
        for got in ex.map(one, sites[:360]):
            rows += got
            used += bool(got)
    print("  sites with data:", used, flush=True)
    return rows


if __name__ == "__main__":
    name, out = sys.argv[1], Path(sys.argv[2])
    t = time.time()
    rows = {"nyc": nyc, "chicago": chicago, "england": england}[name]()
    out.mkdir(parents=True, exist_ok=True)
    (out / f"{name}.json").write_text(json.dumps(rows))
    print(f"{name}: {len(rows)} rows, {len({r[0] for r in rows})} roads, {time.time() - t:.0f}s")
    if rows:
        print("  sample", rows[len(rows) // 2])
