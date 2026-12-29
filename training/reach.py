"""How far along the road can one sensor speak for? Usage: python reach.py <dir> <old_dir>
Predicts each sensor's second week from a neighbour's first week, against what the router assumes there."""
import sys, math
sys.argv = [sys.argv[0], sys.argv[1], sys.argv[2], "none"]
import importlib.util, pathlib
src = (pathlib.Path(__file__).parent / "build_roads.py").read_text().split('if mode == "test":')[0]
exec(src)
S = england(); ids = list(S); P = {}
days = sorted({r[0] for s in S.values() for r in s["rows"]}); cut = days[len(days) // 2]
for i in ids: P[i] = profile([r for r in S[i]["rows"] if r[0] < cut])
grid = defaultdict(list)
for i in ids:
    if P[i] is not None: grid[round(S[i]["at"][0] / .05), round(S[i]["at"][1] / .08)].append(i)
ROUTER = {"M": 97, "A": 63}

# Half the sensors are hidden completely and predicted only from the other half. Squares of about 25 km are split in two:
# the way of combining sensors is chosen on one half and scored on the other.
def parts(D, js, k, rt):
    A = np.array([P[j] for j in js]); w = 1 / (.3 + np.array(D)); g = np.exp((np.log(A) * w[:, None, None]).sum(0) / w.sum())
    med = np.exp(np.median(np.log(A), 0)); out = {"nearest": A[0], "median": med, "weighted": g}
    for n, b in (("median", med), ("weighted", g)):
        out[n + " half router"] = np.sqrt(b * rt)
        shape = b / np.quantile(b[0], .75); out[n + " shape only"] = shape * rt
    return out
import random
hidden = {i for i in ids if random.Random(i).random() < .5}
res = defaultdict(list); stretch = defaultdict(lambda: defaultdict(list))
for i in ids:
    s = S[i]
    if P[i] is None or i not in hidden: continue
    te = [r for r in s["rows"] if r[0] >= cut]
    if len(te) < 60: continue
    gy, gx = round(s["at"][0] / .05), round(s["at"][1] / .08); c = []
    for a in (-1, 0, 1):
        for b in (-1, 0, 1):
            for j in grid[gy + a, gx + b]:
                o = S[j]
                if j not in hidden and o["cls"] == s["cls"] and abs((o["head"] - s["head"] + 540) % 360 - 180) < 30:
                    dy, dx = (o["at"][0] - s["at"][0]) * 111.2, (o["at"][1] - s["at"][1]) * 111.2 * math.cos(math.radians(s["at"][0])); D = math.hypot(dx, dy)
                    if D > .05 and abs(math.cos(math.atan2(dx, dy) - math.radians(s["head"]))) > .7: c.append((D, j))
    c.sort(); cell = (round(s["at"][0] / .22), round(s["at"][1] / .36)); half = hash(cell) % 2
    w = np.array([r[1] for r in te]); h = np.array([r[2] for r in te]); v = np.array([r[3] for r in te]); kd = np.where(w <= 3, 0, w - 3); rush = (w < 5) & np.isin(h, RUSH)
    rt = ROUTER[s["cls"]]
    for reach in (.75, 1.5, 3):
        for need in (1, 2):
            near = [x for x in c if x[0] <= reach][:5]
            if len(near) < need: continue
            M = parts([x[0] for x in near], [x[1] for x in near], 0, rt); M["router"] = np.full((4, 24), float(rt)); M["own"] = P[i]
            for n, A in M.items():
                f = A[kd, h]; e = np.abs(v / f - 1); res[s["cls"], reach, need, half, n].append((e.mean(), e[rush].mean()))
                stretch[s["cls"], reach, need, half, n][cell, s["head"] // 45].append(((1 / v[rush]).mean(), (1 / f[rush]).mean()))
for cls in "MA":
    for reach in (.75, 1.5, 3):
        for need in (1, 2):
            print(f"{cls} within {reach} km, at least {need} sensors")
            for n in ("router", "nearest", "median", "weighted", "weighted half router", "own"):
                t = []
                for half in (0, 1):
                    if not res[cls, reach, need, half, n]: continue
                    a = 100 * np.mean(res[cls, reach, need, half, n], 0); g = [np.sum(x, 0) for x in stretch[cls, reach, need, half, n].values() if len(x) >= 4]
                    t.append(f"n={len(res[cls, reach, need, half, n]):4} any {a[0]:4.1f} rush {a[1]:4.1f} stretch {100 * np.mean([abs(y / x - 1) for x, y in g]) if g else float('nan'):4.1f}")
                print(f"   {n:22}", " | ".join(t))
