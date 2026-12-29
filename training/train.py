"""Trains Route's traffic predictor and measures it on roads it has never seen.

Usage: python train.py <data_dir> <cv|region|final> [model_out.json]
The network predicts log(measured speed / the router's usual speed) from the road type, limit, how built-up the
area is, the weekday and the local hour.
"""
import json, sys, time
from pathlib import Path
import numpy as np

CLASSES = ["motorway", "trunk", "primary", "secondary", "tertiary", "other"]


def features(hour, dow, cls, density, speed, limit):
    """hour is a float in local time, dow 0 = Monday. js/traffic.js mirrors this exactly."""
    a = 2 * np.pi * np.asarray(hour, float) / 24
    dow, density, speed, limit = map(np.asarray, (dow, density, speed, limit))
    c = np.array([CLASSES.index(x) if x in CLASSES else 5 for x in cls])
    cols = [f(k * a) for k in (1, 2, 3, 4) for f in (np.sin, np.cos)]
    cols += [dow <= 3, dow == 4, dow == 5, dow == 6]
    cols += [c == i for i in range(6)]
    cols += [density / 15, speed / 100, limit / 100, limit == 0]
    return np.stack([np.asarray(x, float) for x in cols], 1)


def load(d):
    edges = json.loads((d / "edges.json").read_text())
    acc = {}
    for src in ("nyc", "chicago", "england"):
        for road, _, _, _, dow, hour, v, n in json.loads((d / f"{src}.json").read_text()):
            e = edges.get(road)
            if e and 0 <= hour < 24 and 2 < v < 180 and e["use"] in ("road", "ramp", "turn_channel"):
                acc.setdefault((road, dow, hour), []).append(v)
    keys = [k for k, v in acc.items() if len(v) >= 2]
    E = [edges[k[0]] for k in keys]
    v = np.array([len(acc[k]) / sum(1 / x for x in acc[k]) for k in keys])  # mean travel time across days
    base = np.array([e["speed"] for e in E], float)
    X = features([k[2] + 0.5 for k in keys], [k[1] for k in keys], [e["cls"] for e in E], [e["density"] for e in E], base, [e["limit"] for e in E])
    road = np.array([k[0] for k in keys])
    return dict(X=X, y=np.log(v / base), v=v, base=base, road=road, region=np.array([r[:3] for r in road]),
                hour=np.array([k[2] for k in keys]), dow=np.array([k[1] for k in keys]), cls=np.array([e["cls"] for e in E]))


def weights(D, m):
    """Every road counts equally inside its region, and every region counts equally."""
    w = np.zeros(m.sum())
    road, region = D["road"][m], D["region"][m]
    for r in np.unique(region):
        i = region == r
        _, inv, n = np.unique(road[i], return_inverse=True, return_counts=True)
        x = 1 / n[inv]
        w[i] = x / x.sum()
    return w / w.mean()


def fit(X, y, w, seed=0, width=24, epochs=14, decay=3e-4):
    rng = np.random.default_rng(seed)
    mu, sd = X.mean(0), X.std(0) + 1e-6
    X = (X - mu) / sd
    sizes = [X.shape[1], width, width, 1]
    P = [p for a, b in zip(sizes, sizes[1:]) for p in (rng.normal(0, a ** -0.5, (a, b)), np.zeros(b))]
    P[5][:] = np.average(y, weights=w)
    M, V, t = [np.zeros_like(p) for p in P], [np.zeros_like(p) for p in P], 0
    steps = epochs * (len(X) // 1024 + 1)
    for _ in range(epochs):
        order = rng.permutation(len(X))
        for i in range(0, len(X), 1024):
            b = order[i:i + 1024]
            h1 = np.tanh(X[b] @ P[0] + P[1])
            h2 = np.tanh(h1 @ P[2] + P[3])
            r = (h2 @ P[4] + P[5])[:, 0] - y[b]
            g = (w[b] * np.clip(r, -0.35, 0.35) / len(b))[:, None]  # Huber: odd sensors can't dominate
            g2 = (g @ P[4].T) * (1 - h2 ** 2)
            g1 = (g2 @ P[2].T) * (1 - h1 ** 2)
            G = [X[b].T @ g1, g1.sum(0), h1.T @ g2, g2.sum(0), h2.T @ g, g.sum(0)]
            t += 1
            lr = 4e-3 * 0.5 * (1 + np.cos(np.pi * t / steps))
            for j in range(6):
                M[j] = 0.9 * M[j] + 0.1 * G[j]
                V[j] = 0.999 * V[j] + 0.001 * G[j] ** 2
                P[j] -= lr * (M[j] / (1 - 0.9 ** t) / (np.sqrt(V[j] / (1 - 0.999 ** t)) + 1e-8) + (decay * P[j] if j % 2 == 0 else 0))
    return mu, sd, P


def predict(model, X):
    mu, sd, P = model
    return (np.tanh(np.tanh((X - mu) / sd @ P[0] + P[1]) @ P[2] + P[3]) @ P[4] + P[5])[:, 0]


def wmean(x, w):
    return float((x * w).sum() / w.sum())


def score(D, m, p):
    """Mean error in travel time, each road and region weighted equally."""
    w, ratio = weights(D, m), D["v"][m] / D["base"][m]
    peak = (D["dow"][m] < 5) & np.isin(D["hour"][m], (7, 8, 16, 17, 18))
    err = lambda q: np.abs(np.exp(-q) - 1 / ratio) * ratio
    out = {}
    for name, q in (("router alone", np.zeros(m.sum())), ("trained", p)):
        e = err(q)
        out[name] = [round(100 * wmean(e, w), 1), round(100 * wmean(e[peak], w[peak]), 1)]
    return out


def flat(D, tr, te):
    """A simpler rival: one fixed correction per road type, no idea of the time."""
    w, y, c = weights(D, tr), D["y"][tr], D["cls"][tr]
    avg = np.average(y, weights=w)
    table = {k: np.average(y[c == k], weights=w[c == k]) for k in np.unique(c)}
    return np.array([table.get(k, avg) for k in D["cls"][te]])


if __name__ == "__main__":
    d, mode, t0 = Path(sys.argv[1]), sys.argv[2], time.time()
    D = load(d)
    print(f"{len(D['y'])} hourly averages, {len(set(D['road']))} roads", {str(r): len(set(D['road'][D['region'] == r])) for r in np.unique(D['region'])})
    if mode == "cv":
        roads = np.unique(D["road"])
        fold = dict(zip(np.random.default_rng(1).permutation(roads), np.arange(len(roads)) % 4))
        f = np.array([fold[r] for r in D["road"]])
        p, q = np.zeros(len(f)), np.zeros(len(f))
        for k in range(4):
            tr, te = f != k, f == k
            p[te] = predict(fit(D["X"][tr], D["y"][tr], weights(D, tr)), D["X"][te])
            q[te] = flat(D, tr, te)
        for name in ("all", *np.unique(D["region"])):
            m = np.ones(len(f), bool) if name == "all" else D["region"] == name
            s = score(D, m, p[m])
            print(f"unseen roads, {name}: [any time %, weekday rush %]", s, "fixed per road type", score(D, m, q[m])["trained"])
    elif mode == "region":
        for r in np.unique(D["region"]):
            tr, te = D["region"] != r, D["region"] == r
            print(f"region never seen in training, {r}:", score(D, te, predict(fit(D["X"][tr], D["y"][tr], weights(D, tr)), D["X"][te])), "fixed per road type", score(D, te, flat(D, tr, te))["trained"])
    else:
        m = np.ones(len(D["y"]), bool)
        mu, sd, P = fit(D["X"], D["y"], weights(D, m))
        r5 = lambda a: np.round(a, 5).tolist()
        Path(sys.argv[3]).write_text(json.dumps(dict(classes=CLASSES, mu=r5(mu), sd=r5(sd), layers=[[r5(P[i]), r5(P[i + 1])] for i in (0, 2, 4)])))
        for cls, dens, sp, lim in (("motorway", 8, 90, 113), ("primary", 13, 35, 48)):
            ys = np.exp(predict((mu, sd, P), features(np.arange(24) + 0.5, [1] * 24, [cls] * 24, [dens] * 24, [sp] * 24, [lim] * 24)))
            print(cls, "Tuesday speed vs router by hour:", np.round(ys, 2).tolist())
    print(f"{time.time() - t0:.0f}s")
