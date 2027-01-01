#!/usr/bin/env python3
"""
Sculpt the steel sim's prairie dog and write web/models/prairie_dog.glb.

The animal is built from rounded shapes blended into one smooth surface, turned into a mesh,
thinned out, then colored and given short tufts of fur. Needs numpy and scipy only.

Units are meters, y is up, it stands on y = 0 and looks toward +z. The file holds three meshes:
"near" with locks of fur, "far" with fewer triangles and no fur, and "hit", a coarse shell for bullets.
Vertex color alpha is 1 for fur and 0 for eyes, nose and claws, which are bare and shiny.
"""
import heapq
import json
import struct
from multiprocessing import Pool
from pathlib import Path

import numpy as np
from scipy.ndimage import map_coordinates

OUT = Path(__file__).resolve().parent.parent / 'web/models/prairie_dog.glb'
V = lambda *a: np.array(a, float)
rng = np.random.default_rng(7)


# ---- Shapes: signed distance, negative inside ----

def ellipsoid(p, c, r, tilt=0.0):
    q = p - V(*c)
    if tilt:  # Nose up or down, about x
        ca, sa = np.cos(tilt), np.sin(tilt)
        q = np.stack([q[..., 0], q[..., 1] * ca - q[..., 2] * sa, q[..., 1] * sa + q[..., 2] * ca], -1)
    r = V(*r)
    k0 = np.linalg.norm(q / r, axis=-1)
    k1 = np.linalg.norm(q / (r * r), axis=-1)
    return k0 * (k0 - 1) / np.maximum(k1, 1e-9)


def limb(p, a, b, ra, rb):
    a, b = V(*a), V(*b)
    t = np.clip(((p - a) @ (b - a)) / ((b - a) @ (b - a)), 0, 1)
    return np.linalg.norm(p - (a + t[..., None] * (b - a)), axis=-1) - (ra + (rb - ra) * t)


def join(a, b, k):
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0, 1)
    return b + (a - b) * h - k * h * (1 - h)


def both(c, s):
    return (c[0] * s,) + tuple(c[1:])


HEAD, GROW = V(0, 0.322, 0), 1.17  # The head is laid out small, then grown from the top of the neck
grown = lambda *at: tuple(HEAD + (V(*at) - HEAD) * GROW)
EYE, EYE_R = grown(0.0248, 0.3470, 0.0385), 0.0070
NOSE = grown(0, 0.3330, 0.0755)
NOSE_R = (0.0058, 0.0044, 0.0042)
FINGERS = [(-0.0055, 0.000), (-0.0018, 0.0022), (0.0020, 0.0020), (0.0056, -0.0004)]
TOES = [(-0.0105, -0.002), (-0.0036, 0.003), (0.0036, 0.003), (0.0105, -0.002)]


def claws():
    """Ends of every digit: from, to, and the thickness there"""
    out = []
    for s in (-1, 1):
        for dx, dy in FINGERS:
            out.append((V(s * 0.0155 + dx, 0.1925 + dy, 0.0885), V(s * 0.0150 + dx * 1.25, 0.1790 + dy, 0.0950), 0.0017))
        for dx, dz in TOES:
            out.append((V(s * 0.0490 + dx, 0.0062, 0.0830 + dz), V(s * 0.0500 + dx * 1.15, 0.0030, 0.0960 + dz), 0.0019))
    return out


def dog(p):
    # Heavy pear-shaped body, sitting up on its haunches
    d = ellipsoid(p, (0, 0.088, -0.004), (0.066, 0.082, 0.060))
    d = join(d, limb(p, (0, 0.110, -0.004), (0, 0.225, -0.006), 0.0620, 0.0460), 0.030)
    d = join(d, ellipsoid(p, (0, 0.130, 0.020), (0.050, 0.070, 0.046)), 0.030)  # Belly
    d = join(d, limb(p, (0, 0.225, -0.006), (0, 0.318, 0.002), 0.0450, 0.0355), 0.026)  # Thick neck
    # Broad flat head with full cheeks and a short blunt muzzle
    q = HEAD + (p - HEAD) / GROW
    head = ellipsoid(q, (0, 0.344, 0.012), (0.0320, 0.0255, 0.0380), 0.10)
    head = join(head, limb(q, (0, 0.339, 0.034), (0, 0.3320, 0.0620), 0.0205, 0.0125), 0.014)
    for s in (-1, 1):
        head = join(head, ellipsoid(q, (s * 0.0210, 0.3285, 0.0240), (0.0165, 0.0155, 0.0210)), 0.012)
        head = join(head, ellipsoid(q, (s * 0.0066, 0.3272, 0.0630), (0.0082, 0.0068, 0.0090)), 0.005)  # Lips
        head = join(head, ellipsoid(q, (s * 0.0205, 0.3565, 0.0340), (0.0075, 0.0038, 0.0120)), 0.010)  # Brow
    head = join(head, ellipsoid(q, (0, 0.3205, 0.0490), (0.0095, 0.0060, 0.0125)), 0.006)  # Chin
    head *= GROW
    d = join(d, head, 0.018)
    for s in (-1, 1):
        ear = ellipsoid(p, grown(s * 0.0305, 0.3530, -0.0060), (0.0046, 0.0088, 0.0090))
        ear = np.maximum(ear, -ellipsoid(p, grown(s * 0.0340, 0.3535, -0.0020), (0.0036, 0.0060, 0.0060)))
        d = join(d, ear, 0.004)
        # Hind legs folded under, long flat feet
        d = join(d, ellipsoid(p, (s * 0.0480, 0.0600, 0.0100), (0.0285, 0.0500, 0.0420)), 0.016)
        d = join(d, limb(p, (s * 0.0470, 0.0130, 0.0150), (s * 0.0490, 0.0100, 0.0700), 0.0125, 0.0100), 0.012)
        for dx, dz in TOES:
            d = join(d, limb(p, (s * 0.0490 + dx * 0.8, 0.0085, 0.0660), (s * 0.0490 + dx, 0.0062, 0.0830 + dz), 0.0048, 0.0034), 0.003)
        # Arms: shoulder, elbow out to the side, hands held together over the chest
        d = join(d, ellipsoid(p, (s * 0.0385, 0.2180, 0.0060), (0.0205, 0.0300, 0.0240)), 0.018)
        d = join(d, limb(p, (s * 0.0440, 0.2120, 0.0120), (s * 0.0475, 0.1700, 0.0330), 0.0165, 0.0115), 0.012)
        d = join(d, limb(p, (s * 0.0475, 0.1700, 0.0330), (s * 0.0190, 0.1960, 0.0760), 0.0112, 0.0068), 0.008)
        d = join(d, ellipsoid(p, (s * 0.0165, 0.1965, 0.0815), (0.0078, 0.0068, 0.0080)), 0.005)
        for dx, dy in FINGERS:
            d = join(d, limb(p, (s * 0.0160 + dx * 0.9, 0.1965 + dy, 0.0840), (s * 0.0155 + dx, 0.1900 + dy, 0.0890), 0.0031, 0.0024), 0.0018)
    # Short tail lying on the ground behind
    d = join(d, limb(p, (0, 0.045, -0.055), (0, 0.020, -0.098), 0.0160, 0.0125), 0.016)
    d = join(d, limb(p, (0, 0.020, -0.098), (0.006, 0.015, -0.150), 0.0125, 0.0085), 0.008)
    # Sockets for the eyes
    for s in (-1, 1):
        d = np.maximum(d, -(np.linalg.norm(p - V(*both(EYE, s)), axis=-1) - EYE_R * 1.02))
    return d


def extras(p):
    """Bare parts: eyeballs, nose and claws"""
    d = np.full(p.shape[:-1], 1.0)
    for s in (-1, 1):
        d = np.minimum(d, np.linalg.norm(p - V(*both(EYE, s)), axis=-1) - EYE_R)
    d = np.minimum(d, ellipsoid(p, NOSE, NOSE_R))
    for a, b, r in claws():
        d = np.minimum(d, limb(p, a, b, r, r * 0.35))
    return d


def whole(p):
    return np.minimum(dog(p), extras(p))


# ---- Mesh: surface nets, then merging edges that cost the least shape ----

def surface(f, lo, hi, step):
    n = np.ceil((np.array(hi) - lo) / step).astype(int) + 1
    axes = [lo[i] + step * np.arange(n[i]) for i in range(3)]
    g = np.stack(np.meshgrid(*axes, indexing='ij'), -1)
    with Pool(4) as pool:
        d = np.concatenate(pool.map(f, np.array_split(g, 16)), 0)
    corners = [(i, j, k) for i in (0, 1) for j in (0, 1) for k in (0, 1)]
    at = lambda c: d[c[0]:n[0] - 1 + c[0], c[1]:n[1] - 1 + c[1], c[2]:n[2] - 1 + c[2]]
    total, count = np.zeros(tuple(n - 1) + (3,)), np.zeros(tuple(n - 1))
    for a in corners:
        for ax in range(3):
            if a[ax]: continue
            b = tuple(1 if i == ax else a[i] for i in range(3))
            da, db = at(a), at(b)
            cut = (da < 0) != (db < 0)
            t = np.where(cut, da / np.where(cut, da - db, 1), 0)
            q = np.array(a, float) * np.ones(t.shape + (3,))
            q[..., ax] += t
            total += q * cut[..., None]
            count += cut
    live = count > 0
    index = np.full(live.shape, -1)
    index[live] = np.arange(live.sum())
    cells = np.argwhere(live)
    verts = np.array(lo) + step * (cells + total[live] / count[live][:, None])
    faces = []
    for ax in range(3):
        u, v = (ax + 1) % 3, (ax + 2) % 3
        sl = [slice(1, n[i] - 1) for i in range(3)]
        sl[ax] = slice(0, n[ax] - 1)
        s2 = list(sl)
        s2[ax] = slice(1, n[ax])
        da, db = d[tuple(sl)], d[tuple(s2)]
        for inside in (True, False):
            e = np.argwhere(((da < 0) & (db >= 0)) if inside else ((da >= 0) & (db < 0)))
            e[:, u] += 1
            e[:, v] += 1
            quad = []
            for du, dv in ((1, 1), (0, 1), (0, 0), (1, 0)):
                c = e.copy()
                c[:, u] -= du
                c[:, v] -= dv
                quad.append(index[c[:, 0], c[:, 1], c[:, 2]])
            a, b, c, e4 = quad if inside else quad[::-1]
            faces += [np.stack([a, b, c], 1), np.stack([a, c, e4], 1)]
    return verts, np.concatenate(faces)


def simplify(v, f, target, keep):
    """Quadric edge collapse. keep = how dearly each vertex holds its place."""
    v, f = v.copy(), [list(t) for t in f]
    near = [set() for _ in v]
    Q = np.zeros((len(v), 4, 4))
    for i, t in enumerate(f):
        n = np.cross(v[t[1]] - v[t[0]], v[t[2]] - v[t[0]])
        area = np.linalg.norm(n)
        if area > 0: n = n / area
        plane = np.append(n, -n @ v[t[0]])
        for a in t:
            near[a].add(i)
            Q[a] += np.outer(plane, plane) * area * keep[a]
    alive, stamp, heap = np.ones(len(f), bool), np.zeros(len(v), int), []

    def push(a, b):
        q = Q[a] + Q[b]
        spots = [(v[a] + v[b]) / 2, v[a], v[b]]
        try:
            best = np.linalg.solve(q[:3, :3] + 1e-9 * np.trace(q) * np.eye(3), -q[:3, 3])
            if np.linalg.norm(best - spots[0]) < 1.5 * np.linalg.norm(v[a] - v[b]): spots.append(best)
        except np.linalg.LinAlgError:
            pass
        cost = [np.append(s, 1) @ q @ np.append(s, 1) for s in spots]
        k = int(np.argmin(cost))
        length = ((v[a] - v[b]) ** 2).sum()
        heapq.heappush(heap, (cost[k] + 1e-7 * length * (keep[a] + keep[b]), a, b, stamp[a], stamp[b], tuple(spots[k])))

    for a, b in {tuple(sorted((t[i], t[(i + 1) % 3]))) for t in f for i in range(3)}: push(a, b)
    left = len(f)
    while left > target and heap:
        _, a, b, sa, sb, spot = heapq.heappop(heap)
        if stamp[a] != sa or stamp[b] != sb: continue
        ring = lambda x: {c for i in near[x] for c in f[i]} - {x}
        if len(ring(a) & ring(b)) != 2: continue
        spot = np.array(spot)
        flips = False
        for x, y in ((a, b), (b, a)):
            for i in near[x]:
                t = f[i]
                if y in t: continue
                p = [v[c] for c in t]
                q = [spot if c == x else v[c] for c in t]
                n0, n1 = np.cross(p[1] - p[0], p[2] - p[0]), np.cross(q[1] - q[0], q[2] - q[0])
                if n0 @ n1 < 0.2 * np.linalg.norm(n0) * np.linalg.norm(n1): flips = True
        if flips: continue
        v[a] = spot
        Q[a] += Q[b]
        keep[a] = max(keep[a], keep[b])
        for i in list(near[b]):
            if a in f[i]:
                alive[i] = False
                left -= 1
                for c in f[i]: near[c].discard(i)
            else:
                f[i][f[i].index(b)] = a
                near[a].add(i)
        near[b].clear()
        stamp[b] = -1
        stamp[a] += 1
        for c in ring(a): push(*sorted((a, c)))
    f = np.array(f)[alive]
    used, f = np.unique(f, return_inverse=True)
    return v[used], f.reshape(-1, 3)


def normals(p, f=whole, e=0.0006):
    g = np.stack([f(p + V(*(e * (i == k) for i in range(3)))) - f(p - V(*(e * (i == k) for i in range(3)))) for k in range(3)], -1)
    return g / np.maximum(np.linalg.norm(g, axis=1), 1e-9)[:, None]


# ---- Coat ----

smooth = lambda a, b, x: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))
NOISE = rng.random((32, 32, 32))


def noise(p, size):
    return map_coordinates(NOISE, (p / size).T, order=1, mode='grid-wrap')


def coat(p, n):
    """Linear color of the fur. Buff all over, paler below, with dark markings on the face and tail."""
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    c = np.tile(V(0.262, 0.146, 0.066), (len(p), 1))
    q = HEAD + (p - HEAD) / GROW  # Head markings are laid out on the small head
    hx, hy, hz = np.abs(q[:, 0]), q[:, 1], q[:, 2]
    patchy = 0.5 * (noise(p, 0.012) - 0.5)

    def paint(color, amount):
        c[:] += (V(*color) - c) * np.clip(amount, 0, 1)[:, None]

    paint((0.170, 0.092, 0.042), smooth(0.25, -0.5, n[:, 2]) * 0.75)  # Back
    front = smooth(0.0, 0.95, n[:, 2] + patchy) * smooth(0.056, 0.016, x + 0.02 * patchy)
    paint((0.400, 0.270, 0.145), front * smooth(0.335, 0.300, y) * smooth(0.02, 0.06, y) * 0.90)  # Chest and belly
    head = smooth(0.318, 0.332, y)
    paint((0.185, 0.096, 0.040), head * smooth(0.2, 0.8, n[:, 1]) * 0.8)  # Crown
    paint((0.420, 0.295, 0.165), smooth(0.335, 0.326, hy) * smooth(0.032, 0.050, hz) * smooth(0.300, 0.316, hy) * 0.9)  # Chin and lips
    eye = np.linalg.norm(np.stack([x, y, z], 1) - V(*EYE), axis=1)
    paint((0.400, 0.275, 0.155), smooth(0.0140, 0.0100, eye) * 0.7)  # Pale ring
    cheek = np.linalg.norm((np.stack([hx, hy, hz], 1) - V(0.0285, 0.3330, 0.0310)) / V(1, 0.75, 1.3), axis=1)
    paint((0.130, 0.072, 0.034), smooth(0.0110, 0.0040, cheek) * 0.55)  # Dark patch under the eye
    paint((0.110, 0.064, 0.034), smooth(0.0095, 0.0070, eye) * 0.9)  # Lids
    paint((0.210, 0.118, 0.056), smooth(0.056, 0.068, hz) * head * smooth(0.329, 0.336, hy) * 0.8)  # Bridge of the nose
    paint((0.330, 0.220, 0.120), smooth(0.016, 0.010, y) * 0.8)  # Feet
    paint((0.330, 0.215, 0.115), smooth(0.068, 0.082, z) * smooth(0.215, 0.205, y) * smooth(0.17, 0.18, y) * 0.8)  # Hands
    paint((0.030, 0.022, 0.016), smooth(-0.116, -0.134, z))  # Tail tip
    c *= (0.78 + 0.44 * (0.6 * noise(p, 0.0045) + 0.4 * noise(p + 3.1, 0.016)))[:, None]
    return c


def bare(p):
    """Color and mask of the shiny parts"""
    ap = np.stack([np.abs(p[:, 0]), p[:, 1], p[:, 2]], 1)
    eye = np.linalg.norm(ap - V(*EYE), axis=1) - EYE_R
    nose = ellipsoid(p, NOSE, NOSE_R)
    claw = np.min([limb(p, a, b, r, r * 0.35) for a, b, r in claws()], axis=0)
    fur = dog(p)
    c, m = np.zeros((len(p), 3)), np.zeros(len(p), bool)
    for d, color in ((eye, (0.006, 0.005, 0.004)), (nose, (0.030, 0.020, 0.018)), (claw, (0.035, 0.026, 0.020))):
        hit = (d < 0.0004) & (d < fur + 0.0002)
        c[hit], m[hit] = color, True
    return c, m


def openness(p, n):
    """Share of the sky a point can see past the rest of the body, from how fast the surface falls away"""
    out = np.ones(len(p))
    for h, w in ((0.004, 0.20), (0.010, 0.25), (0.022, 0.25), (0.045, 0.20)):
        out -= w * np.clip(1 - whole(p + n * h) / h, 0, 1)
    return np.clip(out, 0.15, 1)


def lay(p, n):
    """Which way the fur lies: back from the nose over the head, down the body, out along the tail"""
    head = smooth(0.315, 0.335, p[:, 1])[:, None]
    tail = smooth(-0.070, -0.095, p[:, 2])[:, None]
    way = V(0, -1, -0.10) * (1 - head) + V(0, 0.05, -1) * head
    way = way * (1 - tail) + V(0, -0.1, -1) * tail
    way = way - (way * n).sum(1)[:, None] * n
    return way / np.maximum(np.linalg.norm(way, axis=1), 1e-6)[:, None]


def tufts(v, f, count):
    """Single-triangle locks of fur, standing just clear of the skin"""
    a, b, c = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    area = np.linalg.norm(np.cross(b - a, c - a), axis=1)
    area = area * (1 + 2.5 * smooth(0.315, 0.335, (a + b + c)[:, 1] / 3))  # Finer and closer on the head
    t = rng.choice(len(f), count, p=area / area.sum())
    r1, r2 = np.sqrt(rng.random(count)), rng.random(count)
    p = a[t] * (1 - r1)[:, None] + b[t] * (r1 * (1 - r2))[:, None] + c[t] * (r1 * r2)[:, None]
    n = normals(p)
    _, skin = bare(p)
    hand = (p[:, 2] > 0.068) & (p[:, 1] < 0.215) & (p[:, 1] > 0.16)
    ok = ~skin & ~hand & (p[:, 1] > 0.014) & (np.linalg.norm(np.abs(p * V(1, 0, 0)) + p * V(0, 1, 1) - V(*EYE), axis=1) > 0.011)
    ok &= ~((p[:, 2] > 0.066) & (p[:, 1] > 0.31))
    p, n = p[ok], n[ok]
    m = len(p)
    head, tail = smooth(0.315, 0.335, p[:, 1]), smooth(-0.080, -0.100, p[:, 2])
    length = (0.0125 * (1 - head) + 0.0048 * head) * (1 - tail) + 0.0200 * tail
    length *= 0.65 + 0.7 * rng.random(m)
    way = lay(p, n) + rng.normal(0, 0.16, (m, 3))
    rise = ((0.26 + 0.20 * rng.random(m) + 0.25 * tail) * (1 - 0.8 * smooth(0.1, 0.6, -n[:, 1] * (p[:, 1] > 0.28))))[:, None]
    out = way + n * rise
    out /= np.linalg.norm(out, axis=1)[:, None]
    side = np.cross(out, n)
    side /= np.maximum(np.linalg.norm(side, axis=1), 1e-6)[:, None]
    wide = (0.0011 + 0.0009 * rng.random(m))[:, None] * (1 - 0.55 * head[:, None])
    root = p - n * 0.0008
    tips = p + out * length[:, None]
    verts = np.stack([root - side * wide, root + side * wide, tips], 1).reshape(-1, 3)
    color = coat(p, n)
    grizzle = (0.78 + 0.50 * rng.random(m))[:, None]  # Light and dark hairs mixed
    shade = openness(p, n)[:, None]
    cols = np.stack([color * 0.86 * shade, color * 0.86 * shade, color * grizzle * 1.06 * np.minimum(1, shade + 0.15)], 1).reshape(-1, 3)
    norm = np.repeat(n + 0.08 * out, 3, 0)
    norm /= np.linalg.norm(norm, axis=1)[:, None]
    return verts, norm, cols, np.arange(3 * m).reshape(-1, 3)


def write(meshes):
    blob, views, accessors, entries = b'', [], [], []

    def add(data, kind, comp, target, **more):
        nonlocal blob
        blob += b'\0' * (-len(blob) % 4)
        views.append(dict(buffer=0, byteOffset=len(blob), byteLength=data.nbytes, target=target))
        accessors.append(dict(bufferView=len(views) - 1, componentType=comp, count=len(data), type=kind, **more))
        blob += data.tobytes()
        return len(accessors) - 1

    for name, v, n, c, f in meshes:
        v = v.astype('<f4')
        attributes = dict(POSITION=add(v, 'VEC3', 5126, 34962, min=v.min(0).tolist(), max=v.max(0).tolist()))
        if n is not None: attributes['NORMAL'] = add(n.astype('<f4'), 'VEC3', 5126, 34962)
        if c is not None:
            # Stored as 16 bit, the darks need the steps
            attributes['COLOR_0'] = add(np.round(np.clip(c, 0, 1) * 65535).astype('<u2'), 'VEC4', 5123, 34962, normalized=True)
        entries.append(dict(name=name, primitives=[dict(attributes=attributes, indices=add(f.reshape(-1).astype('<u4'), 'SCALAR', 5125, 34963))]))
    blob += b'\0' * (-len(blob) % 4)
    doc = json.dumps(dict(asset=dict(version='2.0', generator='make_prairie_dog.py'), scene=0, scenes=[dict(nodes=list(range(len(entries))))],
                          nodes=[dict(mesh=i, name=e['name']) for i, e in enumerate(entries)], meshes=entries, accessors=accessors, bufferViews=views,
                          buffers=[dict(byteLength=len(blob))]), separators=(',', ':')).encode()
    doc += b' ' * (-len(doc) % 4)
    OUT.write_bytes(struct.pack('<III', 0x46546C67, 2, 28 + len(doc) + len(blob)) + struct.pack('<II', len(doc), 0x4E4F534A) + doc +
                    struct.pack('<II', len(blob), 0x004E4942) + blob)


def painted(v, n):
    """Color of the skin, with the shade baked in, and alpha 0 on the bare parts"""
    c = coat(v, n) * 0.86
    shiny, mask = bare(v)
    c[mask] = shiny[mask]
    c *= np.where(mask, 1, openness(v, n))[:, None]
    return np.c_[c, ~mask]


def main():
    lo, hi = V(-0.09, -0.008, -0.17), V(0.09, 0.385, 0.11)
    v, f = surface(whole, lo, hi, 0.0022)
    print('sculpted', len(v), 'points', len(f), 'triangles')
    # Keep the detail in the face, hands and feet
    keep = 1 + 14 * smooth(0.318, 0.33, v[:, 1]) * smooth(-0.01, 0.03, v[:, 2]) + 14 * smooth(0.066, 0.076, v[:, 2])
    keep += 60 * (extras(v) < 0.001)
    v, f = simplify(v, f, 5200, keep)
    far_v, far_f = simplify(v, f, 1300, 1 + 6 * smooth(0.318, 0.33, v[:, 1]))
    hit_v, hit_f = simplify(*surface(dog, lo, hi, 0.008), 420, np.ones(100000))
    for x in (v, far_v): x[:, 1] = np.maximum(x[:, 1], 0)
    n, far_n = normals(v), normals(far_v)
    hv, hn, hc, hf = tufts(v, f, 7000)
    write([('near', np.r_[v, hv], np.r_[n, hn], np.r_[painted(v, n), np.c_[hc, np.ones(len(hc))]], np.r_[f, hf + len(v)]),
           ('far', far_v, far_n, painted(far_v, far_n), far_f), ('hit', hit_v, None, None, hit_f)])
    print('wrote', OUT.name, OUT.stat().st_size // 1024, 'KB; near', len(f), '+ fur', len(hf), 'far', len(far_f), 'hit', len(hit_f), 'height', round(float(v[:, 1].max()), 3))


if __name__ == '__main__':
    main()
