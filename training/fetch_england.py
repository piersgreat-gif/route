"""Hourly speeds from a spread of National Highways sensors across England. Usage: python fetch_england.py <out_dir> <june|march>

june: one sensor about every 1.2 km along each road and direction. march: 150 of the same ones, to test another season.
Rows: site, lat, lon, heading, M or A, date, weekday (0 = Monday), hour, mean speed km/h, vehicles.
"""
import gzip, json, math, random, re, sys, time, urllib.parse, urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

API = "https://webtris.nationalhighways.co.uk/api/v1.0/"
PERIODS = {"june": ("01062026", "14062026"), "march": ("02032026", "15032026")}  # the site publishes months in arrears
LIMIT = 540  # seconds


def get(url):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "route-training/1.0", "Accept-Encoding": "gzip"}), timeout=40) as r:
            body = r.read()
            if r.headers.get("Content-Encoding") == "gzip":
                body = gzip.decompress(body)
            return json.loads(body) if body else None
    except Exception:
        return None


def one(s):
    if time.time() - T0 > LIMIT:
        return []
    a, b = PERIODS[sys.argv[2]]
    r = get(API + "reports/daily?" + urllib.parse.urlencode({"sites": s["Id"], "start_date": a, "end_date": b, "page": 1, "page_size": 1500}))
    if not r or len(r.get("Rows", [])) < 600:
        return []
    acc = {}
    for x in r["Rows"]:
        try:
            v, n = float(x["Avg mph"]), int(x["Total Volume"])
        except (ValueError, TypeError):
            continue
        if v > 0 and n > 0:
            a = acc.setdefault((x["Report Date"][:10], int(x["Time Period Ending"][:2])), [0, 0])
            a[0] += n / v; a[1] += n
    return [[s["Id"], round(s["Latitude"], 5), round(s["Longitude"], 5), s["head"], s["road"], d, date(*map(int, d.split("-"))).weekday(), h, round(n / t * 1.609344, 1), n] for (d, h), (t, n) in acc.items()]


T0, out = time.time(), Path(sys.argv[1])
cells = defaultdict(list)
for s in get(API + "sites")["sites"]:
    name = s["Name"] + " " + s["Description"]
    way = re.search(r"(anti-?clockwise|clockwise|north|south|east|west)", s["Description"].lower())
    if s["Status"] != "Active" or not way or re.search("slip|entry|exit", name.lower()) or not 49 < s["Latitude"] < 56:
        continue
    w = way.group(1)
    if "clock" in w:  # the M25: work out which way that is from the middle of the ring
        ring = math.degrees(math.atan2((s["Longitude"] + .13) * .62, s["Latitude"] - 51.5))
        s["head"] = round(ring + (90 if w[0] == "c" else -90)) % 360
    else:
        s["head"] = {"north": 0, "east": 90, "south": 180, "west": 270}[w]
    s["road"] = "M" if re.match(r"M\d|A\d+M", s["Name"]) or "(M)" in name or " on M" in name else "A"
    line = re.split(r"[/ ]", s["Name"])[0] if "/" in s["Name"] else ""
    cells[(line, w, round(s["Latitude"] * 111.2 / 1.2), round(s["Longitude"] * 67.7 / 1.2))].append(s)
rnd = random.Random(5)
pick = [min(c, key=lambda s: s["Id"]) for c in cells.values()]
rnd.shuffle(pick)
if sys.argv[2] == "march":
    ids = sorted({r[0] for r in json.loads((out / "england_june.json").read_text())})
    keep = set(rnd.sample(ids, 150)); pick = [s for s in pick if s["Id"] in keep]
print(len(pick), "sensors chosen", flush=True)
save = out / f"england_{sys.argv[2]}.json"
rows, used = [], 0
for i in range(0, len(pick), 400):  # saved as it goes
    with ThreadPoolExecutor(8) as ex:
        for got in ex.map(one, pick[i:i + 400]):
            rows += got; used += bool(got)
    save.write_text(json.dumps(rows))
    print(f"{min(i + 400, len(pick))} asked, {used} with data, {len(rows)} hours, {time.time() - T0:.0f}s", flush=True)
