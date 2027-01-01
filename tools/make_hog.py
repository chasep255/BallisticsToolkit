#!/usr/bin/env python3
"""
Sculpt the steel sim's feral hog, teach it to walk and run, and write web/models/hog.glb.

Built like the prairie dog, and with its tools (see make_prairie_dog.py): rounded shapes blended
into one surface, meshed, thinned out, colored and given bristles. This one also has a skeleton, a
walk, a gallop and a pose for lying dead. Needs numpy and scipy only.

Units are meters, y is up, it stands on y = 0 and looks toward +z. The file holds:
"near" with bristles and "far" without, both skinned to the same bones, and a "hit <bone>" shell for
each bone that bullets can strike. The clip "walk" covers the ground at WALK_SPEED
and "run" at RUN_SPEED. "down" is a single pose.
Vertex color alpha is 1 for hair and 0 for eyes, nose, tusks and hooves, which are bare and shiny.
"""
import json
import struct
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

from make_prairie_dog import V, ellipsoid, join, limb, noise, normals, rng, simplify, smooth, surface

OUT = Path(__file__).resolve().parent.parent / 'web/models/hog.glb'

# ---- Skeleton. Legs run shoulder or hip, elbow or stifle, wrist or hock, fetlock, toe ----

WALK_SPEED = 0.8  # m/s, BOAR_CONFIG.walkingSpeed
RUN_SPEED = 3.4  # m/s, BOAR_CONFIG.runningSpeed
FRONT = [V(0.088, 0.560, 0.285), V(0.096, 0.345, 0.170), V(0.088, 0.190, 0.240), V(0.086, 0.070, 0.232), V(0.086, 0.0, 0.290)]
BACK = [V(0.080, 0.500, -0.350), V(0.098, 0.345, -0.275), V(0.088, 0.215, -0.455), V(0.086, 0.070, -0.425), V(0.086, 0.0, -0.367)]
LEGS = {'frontL': (FRONT, 1), 'frontR': (FRONT, -1), 'backL': (BACK, 1), 'backR': (BACK, -1)}
PARTS = ('Upper', 'Lower', 'Cannon', 'Hoof')

BONES = [('body', None, V(0, 0.50, 0)), ('head', 'body', V(0, 0.560, 0.430)), ('tail', 'body', V(0, 0.565, -0.535)),
         ('earL', 'head', V(0.070, 0.625, 0.545)), ('earR', 'head', V(-0.070, 0.625, 0.545))]
for leg, (points, s) in LEGS.items():
    for i, part in enumerate(PARTS):
        BONES.append((leg + part, leg + PARTS[i - 1] if i else 'body', points[i] * V(s, 1, 1)))
NAMES = [b[0] for b in BONES]


# ---- Shapes ----

def leaf(p, base, tip, face, wide, thick):
    """A thin ear: an egg shape from base to tip, flat toward face"""
    base, tip, face = V(*base), V(*tip), V(*face)
    up = (tip - base) / np.linalg.norm(tip - base)
    across = np.cross(up, face)
    across /= np.linalg.norm(across)
    out = np.cross(across, up)
    q = p - (base + tip) / 2
    q = np.stack([q @ across, q @ up, q @ out], -1)
    half = np.linalg.norm(tip - base) / 2
    q[..., 0] *= 1 + 0.55 * np.clip(q[..., 1] / half, -0.6, 1)  # Narrows to a point
    return ellipsoid(q, (0, 0, 0), (wide, half, thick)) * 0.7


def torso(p):
    d = ellipsoid(p, (0, 0.500, 0.165), (0.158, 0.232, 0.335))  # Deep chest
    d = join(d, ellipsoid(p, (0, 0.470, -0.110), (0.160, 0.188, 0.340)), 0.10)  # Belly
    d = join(d, ellipsoid(p, (0, 0.530, -0.350), (0.138, 0.172, 0.215)), 0.08)  # Hams
    d = join(d, ellipsoid(p, (0, 0.665, 0.215), (0.078, 0.120, 0.270)), 0.10)  # High shoulders
    d = join(d, limb(p, (0, 0.655, 0.100), (0, 0.600, -0.360), 0.075, 0.075), 0.08)  # Spine, falling away to the rump
    return d


def skull(p):
    d = limb(p, (0, 0.575, 0.330), (0, 0.560, 0.560), 0.168, 0.122)  # Neck, as thick as the chest
    d = join(d, limb(p, (0, 0.555, 0.560), (0, 0.480, 0.735), 0.112, 0.070), 0.05)
    d = join(d, limb(p, (0, 0.475, 0.730), (0, 0.402, 0.925), 0.064, 0.041), 0.04)  # Long straight snout
    d = join(d, limb(p, (0, 0.450, 0.600), (0, 0.376, 0.860), 0.062, 0.024), 0.03)  # Jaw
    for s in (-1, 1):
        d = join(d, ellipsoid(p, (s * 0.062, 0.478, 0.600), (0.050, 0.068, 0.078)), 0.04)  # Jowl
        d = join(d, ellipsoid(p, (s * 0.046, 0.560, 0.672), (0.030, 0.022, 0.046)), 0.03)  # Brow
        d = join(d, ellipsoid(p, (s * 0.030, 0.418, 0.855), (0.020, 0.018, 0.040)), 0.015)  # Lip, lifted over the tusk
    return d


def ear(p, s):
    d = leaf(p, (s * 0.066, 0.610, 0.545), (s * 0.118, 0.765, 0.530), (s * 0.55, 0.0, 0.85), 0.046, 0.017)
    return np.maximum(d, -leaf(p, (s * 0.074, 0.640, 0.560), (s * 0.120, 0.750, 0.546), (s * 0.55, 0.0, 0.85), 0.030, 0.013))


def leg(p, points, s, part=None):
    """One leg, or a single part of it"""
    a, b, c, d, e = (q * V(s, 1, 1) for q in points)
    if points is FRONT:
        pieces = [join(limb(p, a, b, 0.098, 0.060), ellipsoid(p, a + V(s * 0.012, 0.0, -0.030), (0.064, 0.130, 0.105)), 0.04),
                  limb(p, b, c, 0.056, 0.036), limb(p, c, d, 0.035, 0.028)]
    else:
        pieces = [join(limb(p, a, b, 0.105, 0.074), ellipsoid(p, a + V(s * 0.010, -0.040, -0.015), (0.074, 0.150, 0.130)), 0.04),
                  limb(p, b, c, 0.070, 0.032), join(limb(p, c, d, 0.033, 0.027), limb(p, c + V(0, 0.012, -0.020), c, 0.020, 0.024), 0.02)]
    pieces.append(limb(p, d, d + (e - d) * 0.55, 0.029, 0.030))
    if part is not None: return pieces[part]
    out = pieces[0]
    for piece, k in zip(pieces[1:], (0.030, 0.018, 0.012)): out = join(out, piece, k)
    return out


def tail(p):
    return join(limb(p, (0, 0.575, -0.510), (0, 0.480, -0.590), 0.022, 0.014), limb(p, (0, 0.480, -0.590), (0.010, 0.330, -0.600), 0.014, 0.009), 0.01)


def hog(p):
    d = join(torso(p), skull(p), 0.07)
    for s in (-1, 1): d = join(d, ear(p, s), 0.012)
    for points, s in LEGS.values(): d = join(d, leg(p, points, s), 0.035)
    return join(d, tail(p), 0.012)


# ---- Bare parts, made as their own small meshes so they stay sharp ----

def ball(center, size, rings=8, sides=12):
    u, w = np.meshgrid(np.linspace(0, np.pi, rings + 1), np.linspace(0, 2 * np.pi, sides, endpoint=False), indexing='ij')
    n = np.stack([np.sin(u) * np.cos(w), np.sin(u) * np.sin(w), np.cos(u)], -1).reshape(-1, 3)
    i, j = np.meshgrid(np.arange(rings), np.arange(sides), indexing='ij')
    a, b = (i * sides + j).ravel(), (i * sides + (j + 1) % sides).ravel()
    f = np.r_[np.stack([a, a + sides, b], 1), np.stack([b, a + sides, b + sides], 1)]
    size = V(*size)
    m = n / size
    return V(*center) + n * size, m / np.linalg.norm(m, axis=1)[:, None], f


def horn(path, radii, sides=8):
    """A tapering tube along a path"""
    path = np.array(path, float)
    way = np.gradient(path, axis=0)
    way /= np.maximum(np.linalg.norm(way, axis=1), 1e-9)[:, None]
    x = np.cross(way, V(0.3, 0.2, 1))
    x /= np.linalg.norm(x, axis=1)[:, None]
    y = np.cross(way, x)
    a = np.linspace(0, 2 * np.pi, sides, endpoint=False)
    n = (x[:, None] * np.cos(a)[:, None] + y[:, None] * np.sin(a)[:, None])
    v = path[:, None] + n * np.array(radii)[:, None, None]
    i, j = np.meshgrid(np.arange(len(path) - 1), np.arange(sides), indexing='ij')
    p, q = (i * sides + j).ravel(), (i * sides + (j + 1) % sides).ravel()
    return v.reshape(-1, 3), n.reshape(-1, 3), np.r_[np.stack([p, q, p + sides], 1), np.stack([q, q + sides, p + sides], 1)]


def eye_at(y, z):
    """Middle of an eyeball sunk in the side of the head"""
    x = np.linspace(0.02, 0.16, 400)
    d = hog(np.stack([x, np.full(400, y), np.full(400, z)], 1))
    return V(x[np.argmax(d > 0)] - 0.006, y, z)


def bare_parts():
    out = []

    def add(mesh, color, bone):
        v, n, f = mesh
        c = np.tile(V(*color), (len(v), 1)) if len(np.shape(color)) == 1 else color
        out.append((v, n, np.c_[c, np.zeros(len(v))], f, bone))

    eye = eye_at(0.545, 0.690)
    for s in (-1, 1):
        add(ball(eye * V(s, 1, 1), (0.0125,) * 3), (0.010, 0.006, 0.004), 'head')
        # Tusks curl up and out past the lip
        t = np.linspace(0, 1, 6)[:, None]
        path = V(s * 0.030, 0.398, 0.850) * (1 - t) ** 2 + V(s * 0.066, 0.400, 0.872) * 2 * t * (1 - t) + V(s * 0.060, 0.462, 0.858) * t ** 2
        add(horn(path, [0.0088, 0.0085, 0.0075, 0.0060, 0.0038, 0.0008]), (0.50, 0.42, 0.29), 'head')
    v, n, f = ball((0, 0.400, 0.958), (0.043, 0.037, 0.014), 14, 24)
    hole = np.min([np.linalg.norm((v - V(s * 0.016, 0.402, 0.970)) / V(0.0085, 0.0115, 0.030), axis=1) for s in (-1, 1)], axis=0)
    add((v, n, f), np.where(hole[:, None] < 1, V(0.008, 0.005, 0.004), V(0.085, 0.052, 0.042)), 'head')
    for name, (points, s) in LEGS.items():
        for side in (-1, 1):  # Two toes
            x = s * points[3][0] + side * 0.0165
            z = points[3][2]
            path = [(x, 0.064, z + 0.004), (x, 0.040, z + 0.018), (x, 0.016, z + 0.032), (x, 0.0, z + 0.038), (x, -0.001, z + 0.038)]
            v, n, f = horn(path, [0.014, 0.0185, 0.0215, 0.0225, 0.0], 10)
            v[:, 1] = np.maximum(v[:, 1], 0)
            v[:, 2] += 0.020 * np.clip(1 - v[:, 1] / 0.05, 0, 1) * (v[:, 2] > z + 0.032)  # Pointed in front
            add((v, n, f), (0.022, 0.017, 0.014), name + 'Hoof')
        # Dew claws
        for side in (-1, 1):
            at = V(s * points[3][0] + side * 0.020, 0.070, points[3][2] - 0.026)
            add(horn([at + V(0, 0.012, 0.004), at, at - V(0, 0.018, 0.004)], [0.006, 0.008, 0.002], 6), (0.022, 0.017, 0.014), name + 'Cannon')
    return out


# ---- Which bones carry each point ----

def weights(v):
    w = np.zeros((len(v), len(BONES)))
    at = NAMES.index
    near = {'body': np.minimum(torso(v), 0.6 * skull(v) + 0.4 * np.abs(skull(v)))}
    for name, (points, s) in LEGS.items():
        for i, part in enumerate(PARTS): near[name + part] = leg(v, points, s, i) + (0.010 if i == 0 else 0)
    d = np.stack([near.get(n, np.full(len(v), 9.0)) for n in NAMES], 1)
    pull = np.exp(-(d - d.min(1)[:, None]) / 0.014)
    w += pull
    # The head turns from the middle of the neck on
    turn = smooth(0.360, 0.560, v[:, 2] + 0.35 * (v[:, 1] - 0.55))
    w[:, at('head')] = w[:, 0] * turn
    w[:, 0] *= 1 - turn
    hang = smooth(-0.530, -0.575, v[:, 2]) * (tail(v) < 0.012)
    w *= (1 - hang)[:, None]
    w[:, at('tail')] = hang
    for s, n in ((1, 'earL'), (-1, 'earR')):
        flop = smooth(0.635, 0.680, v[:, 1]) * (ear(v, s) < 0.010)
        w *= (1 - flop)[:, None]
        w[:, at(n)] += flop
    best = np.argsort(-w, 1)[:, :4]
    top = np.take_along_axis(w, best, 1)
    top[top < 0.02 * top[:, :1]] = 0
    return best.astype('u1'), top / top.sum(1)[:, None]


def bound(count, bone):
    """Points that ride on one bone"""
    j, w = np.zeros((count, 4), 'u1'), np.zeros((count, 4))
    j[:, 0], w[:, 0] = NAMES.index(bone), 1
    return j, w


# ---- Coat ----

def coat(p, n):
    """Linear color of the hide and bristles: near black along the back, browner on the flanks and face"""
    y, z = p[:, 1], p[:, 2]
    c = np.tile(V(0.116, 0.080, 0.050), (len(p), 1))

    def paint(color, amount):
        c[:] += (V(*color) - c) * np.clip(amount, 0, 1)[:, None]

    patchy = noise(p, 0.055) - 0.5
    paint((0.190, 0.128, 0.076), smooth(0.25, 0.85, np.abs(n[:, 0])) * smooth(0.34, 0.50, y) * (0.75 + patchy))  # Flanks
    paint((0.044, 0.031, 0.022), smooth(0.35, 0.95, n[:, 1] + 0.6 * patchy) * smooth(0.50, 0.62, y))  # Back
    paint((0.165, 0.118, 0.078), smooth(-0.2, -0.9, n[:, 1]) * smooth(0.22, 0.32, y) * 0.7)  # Thin hair underneath
    paint((0.175, 0.125, 0.082), smooth(0.60, 0.80, z) * smooth(0.0, 0.5, np.abs(n[:, 0]) + patchy) * 0.75)  # Grizzled muzzle
    paint((0.060, 0.040, 0.032), smooth(0.900, 0.945, z))  # Skin behind the nose
    paint((0.040, 0.028, 0.020), smooth(0.33, 0.21, y))  # Black stockings
    paint((0.042, 0.029, 0.021), smooth(0.66, 0.70, y) * smooth(0.48, 0.52, z) * 0.85)  # Ears
    mud = smooth(0.30, 0.06, y + 0.16 * patchy) * smooth(0.45, 0.70, noise(p + 1.7, 0.035))
    paint((0.140, 0.100, 0.062), mud * 0.75)
    mouth = np.abs(y - (0.398 + 0.27 * (0.905 - z))) + 0.05 * (z < 0.74)
    paint((0.010, 0.006, 0.005), smooth(0.0075, 0.0030, mouth) * smooth(0.74, 0.77, z) * 0.9)
    eye = np.linalg.norm(np.stack([np.abs(p[:, 0]), y, z], 1) - EYE, axis=1)
    paint((0.012, 0.009, 0.007), smooth(0.030, 0.018, eye) * 0.9)
    c *= (0.70 + 0.60 * (0.5 * noise(p, 0.011) + 0.5 * noise(p + 3.1, 0.040)))[:, None]
    return c


EYE = eye_at(0.545, 0.690)


def openness(p, n):
    """Share of the sky a point can see past the rest of the body"""
    out = np.ones(len(p))
    for h, w in ((0.012, 0.15), (0.030, 0.22), (0.070, 0.25), (0.140, 0.22)):
        out -= w * np.clip(1 - hog(p + n * h) / h, 0, 1)
    return np.clip(out, 0.18, 1)


def painted(v, n):
    return np.c_[coat(v, n) * 0.85 * openness(v, n)[:, None], np.ones(len(v))]


def bristles(v, f, count):
    """Single-triangle locks: short and flat on the face and legs, long over the body, a standing mane down the spine"""
    a, b, c = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    mid = (a + b + c) / 3
    top = normals(mid, hog, 0.002)[:, 1]
    spine = lambda p, up: smooth(0.055, 0.018, np.abs(p[:, 0])) * smooth(0.55, 0.62, p[:, 1]) * smooth(0.5, 0.85, up) * smooth(0.64, 0.56, p[:, 2])
    area = np.linalg.norm(np.cross(b - a, c - a), axis=1) * (1 + 1.2 * smooth(0.55, 0.65, mid[:, 2]) + 2.5 * spine(mid, top))
    t = rng.choice(len(f), count, p=area / area.sum())
    r1, r2 = np.sqrt(rng.random(count)), rng.random(count)
    p = a[t] * (1 - r1)[:, None] + b[t] * (r1 * (1 - r2))[:, None] + c[t] * (r1 * r2)[:, None]
    ok = (p[:, 1] > 0.085) & (p[:, 2] < 0.915) & (np.linalg.norm(np.stack([np.abs(p[:, 0]), p[:, 1], p[:, 2]], 1) - EYE, axis=1) > 0.024)
    p = p[ok]
    n = normals(p, hog, 0.002)
    m = len(p)
    mane = spine(p, n[:, 1]) * smooth(-0.42, -0.10, p[:, 2])
    face, low = smooth(0.52, 0.66, p[:, 2]), smooth(0.36, 0.26, p[:, 1])
    brush = smooth(0.44, 0.37, p[:, 1]) * (tail(p) < 0.006)
    ears = (p[:, 1] > 0.655) & (p[:, 2] > 0.48)
    length = (0.046 * (1 - face) + 0.018 * face) * (1 - low) + 0.016 * low
    length = np.where(ears, 0.016, length) + 0.058 * mane + 0.060 * brush
    length *= 0.65 + 0.7 * rng.random(m)
    way = np.stack([np.zeros(m), -0.35 - 0.65 * low - brush, -1 + 0.75 * low], 1)
    way = np.where(ears[:, None], V(0, 1, -0.2), way)
    way = way - (way * n).sum(1)[:, None] * n
    way /= np.maximum(np.linalg.norm(way, axis=1), 1e-6)[:, None]
    way += rng.normal(0, 0.15, (m, 3))
    out = way + n * (0.16 + 0.16 * rng.random(m) + 1.5 * mane)[:, None]
    out /= np.linalg.norm(out, axis=1)[:, None]
    side = np.cross(out, n)
    side /= np.maximum(np.linalg.norm(side, axis=1), 1e-6)[:, None]
    wide = ((0.0030 + 0.0026 * rng.random(m)) * (1 - 0.45 * np.maximum(face, low)))[:, None]
    root, tips = p - n * 0.003, p + out * length[:, None]
    verts = np.stack([root - side * wide, root + side * wide, tips], 1).reshape(-1, 3)
    color = coat(p, n)
    shade = openness(p, n)[:, None]
    light = ((0.85 + 1.1 * rng.random(m) ** 2) * (1 - 0.35 * mane))[:, None]  # Split pale ends on some
    cols = np.stack([color * 0.80 * shade, color * 0.80 * shade, color * light * np.minimum(1, shade + 0.1)], 1).reshape(-1, 3)
    norm = np.repeat(n + 0.10 * out, 3, 0)
    norm /= np.linalg.norm(norm, axis=1)[:, None]
    j, w = weights(p)
    return verts, norm, np.c_[cols, np.ones(3 * m)], np.arange(3 * m).reshape(-1, 3), np.repeat(j, 3, 0), np.repeat(w, 3, 0)


# ---- Walk ----

wrap = lambda a: (a + np.pi) % (2 * np.pi) - np.pi


def turn(v, a):
    """Turn (y, z) about the x axis"""
    c, s = np.cos(a), np.sin(a)
    return np.array([v[0] * c - v[1] * s, v[0] * s + v[1] * c])


def gait(title, speed, cycle, grounded, landing, lift, bob, pitch, head, behind=0, frames=32):
    """
    Keys for every bone: turn about x, and how far the body rides up and down.
    cycle: seconds for one full step of all four legs. grounded: share of it a hoof is on the ground.
    behind: how far back the hind feet land.
    landing: when each hoof lands. lift: how high the toes swing. bob, pitch, head: of the body and head over the cycle.
    """
    times = np.arange(frames + 1) / frames
    stride = speed * cycle * grounded
    middle = BONES[0][2][1:]
    turns = {n: np.zeros(frames + 1) for n in NAMES}
    worst = 0
    for name, (points, _) in LEGS.items():
        lands = landing[name]
        front = points is FRONT
        rest = [q[1:] for q in points]
        hoof = rest[3] - rest[4]  # Toe to fetlock
        upper, lower = np.linalg.norm(rest[1] - rest[0]), np.linalg.norm(rest[2] - rest[1])
        angle = lambda a, b: np.arctan2(b[1] - a[1], b[0] - a[0])
        for k, t in enumerate(times):
            u = (t - lands) % 1
            if u < grounded:
                g = u / grounded
                toe = np.array([0, stride * (0.5 - g)])
                roll, flex = 0.62 * max(0, (g - 0.72) / 0.28) ** 2, 0
            else:
                g = (u - grounded) / (1 - grounded)
                # Leaves and meets the ground at the speed of the ground
                slip = -stride / grounded * (1 - grounded)
                z = (2 * g ** 3 - 3 * g ** 2 + 1) * -stride / 2 + (g ** 3 - 2 * g ** 2 + g) * slip + (3 * g ** 2 - 2 * g ** 3) * stride / 2 + (g ** 3 - g ** 2) * slip
                toe = np.array([lift * np.sin(np.pi * g ** 0.8) ** 1.3, z])
                roll = 0.62 * (1 - g) ** 1.5 * (1 + 3.2 * g) * (1 - g ** 4)
                flex = np.sin(np.pi * min(1, g * 1.12)) ** 1.4 if g * 1.12 < 1 else 0
            toe = rest[4] + toe - np.array([0, 0 if front else behind])
            fetlock = toe + turn(hoof, roll)
            top = middle + turn(rest[0] - middle, pitch(t)) + np.array([bob(t), 0])
            swing = wrap(angle(top, fetlock) - angle(rest[0], rest[3]))
            cannon = (swing if front else 0.55 * swing + 0.35 * roll) + flex * (0.95 if front else 0.45)
            wrist = fetlock - turn(rest[3] - rest[2], cannon)
            reach = np.linalg.norm(wrist - top)
            worst = max(worst, reach - (upper + lower) * 0.999)
            reach = min(reach, (upper + lower) * 0.999)
            bend = np.arccos(np.clip((upper ** 2 + reach ** 2 - lower ** 2) / (2 * upper * reach), -1, 1))
            first = angle(top, wrist) + bend * (1 if front else -1)
            knee = top + upper * np.array([np.cos(first), np.sin(first)])
            world = [first - angle(rest[0], rest[1]), angle(knee, wrist) - angle(rest[1], rest[2]), cannon, roll]
            last = pitch(t)
            for part, a in zip(PARTS, world):
                turns[name + part][k] = wrap(a - last)
                last = a
    beat = 4 * np.pi * times
    turns['body'] = pitch(times)
    turns['head'] = head(times)
    turns['tail'] = 0.10 * np.sin(beat)
    turns['earL'] = 0.10 * np.sin(beat + 1.4)
    turns['earR'] = 0.10 * np.sin(beat + 2.2)
    print(title + ': stride', round(stride, 3), 'm, legs over-reach by', round(float(worst) * 1000, 1), 'mm')
    spin = {n: np.stack([np.sin(a / 2), 0 * a, 0 * a, np.cos(a / 2)], 1) for n, a in turns.items()}
    return title, times * cycle, spin, {'body': BONES[0][2] + np.outer(bob(times), V(0, 1, 0))}


def walk():
    return gait('walk', WALK_SPEED, 0.78, 0.62, dict(backL=0.0, frontL=0.25, backR=0.5, frontR=0.75), 0.055,
                bob=lambda t: -0.010 + 0.007 * np.cos(4 * np.pi * (t - 0.06)),
                pitch=lambda t: 0 * t,
                head=lambda t: 0.10 + 0.045 * np.sin(4 * np.pi * t + 0.6))  # Carried low, nodding with the front feet


def run():
    """A gallop: hind feet, then front feet, then all four in the air, with the body rocking over them"""
    rock = lambda t: 0.07 * np.sin(2 * np.pi * (t + 0.02))
    return gait('run', RUN_SPEED, 0.40, 0.26, dict(backL=0.0, backR=0.11, frontL=0.43, frontR=0.55), 0.10,
                bob=lambda t: -0.018 + 0.026 * np.cos(2 * np.pi * (t - 0.93)),
                pitch=rock,
                behind=0.07, head=lambda t: -0.02 - 0.8 * rock(t))  # Held level


def down():
    """Lying dead, legs loose. The sim lays the body on its side."""
    pose = {'head': 0.30, 'tail': -0.25, 'earL': 0.25, 'earR': -0.15,
            'frontLUpper': 0.30, 'frontLLower': 0.20, 'frontLCannon': 0.55, 'frontLHoof': 0.35,
            'frontRUpper': -0.12, 'frontRLower': 0.25, 'frontRCannon': 0.25, 'frontRHoof': 0.30,
            'backLUpper': 0.38, 'backLLower': -0.20, 'backLCannon': 0.10, 'backLHoof': 0.35,
            'backRUpper': 0.10, 'backRLower': -0.30, 'backRCannon': 0.35, 'backRHoof': 0.25}
    spin = {n: np.array([[np.sin(pose.get(n, 0) / 2), 0, 0, np.cos(pose.get(n, 0) / 2)]] * 2) for n in NAMES}
    return 'down', np.array([0.0, 1.0]), spin, {'body': np.array([BONES[0][2]] * 2)}


# ---- File ----

def write(out, bones, skinned, shells, clips):
    """A skinned model. clips: (name, times, {bone: turns as quaternions}, {bone: positions})"""
    names = [b[0] for b in bones]
    blob, views, accessors, meshes, nodes = b'', [], [], [], []

    def add(data, kind, comp, target=None, **more):
        nonlocal blob
        blob += b'\0' * (-len(blob) % 4)
        views.append(dict(buffer=0, byteOffset=len(blob), byteLength=data.nbytes, **(dict(target=target) if target else {})))
        accessors.append(dict(bufferView=len(views) - 1, componentType=comp, count=len(data), type=kind, **more))
        blob += data.tobytes()
        return len(accessors) - 1

    points = lambda v: add(v.astype('<f4'), 'VEC3', 5126, 34962, min=v.astype('<f4').min(0).tolist(), max=v.astype('<f4').max(0).tolist())
    for i, (name, parent, at) in enumerate(bones):
        origin = bones[names.index(parent)][2] if parent else V(0, 0, 0)
        children = [k for k, b in enumerate(bones) if b[1] == name]
        nodes.append(dict(name=name, translation=(at - origin).tolist(), **(dict(children=children) if children else {})))
    inverse = np.tile(np.eye(4), (len(bones), 1, 1))
    for i, b in enumerate(bones): inverse[i, 3, :3] = -b[2]  # Column order
    skin = dict(joints=list(range(len(bones))), skeleton=0, inverseBindMatrices=add(inverse.reshape(-1, 16).astype('<f4'), 'MAT4', 5126))
    roots = [0]
    for name, v, n, c, f, j, w in skinned:
        share = np.round(w * 255).astype(int)
        share[:, 0] += 255 - share.sum(1)
        attributes = dict(POSITION=points(v), NORMAL=add(np.c_[np.round(n * 127), np.zeros(len(n))].astype('i1'), 'VEC3', 5120, 34962, normalized=True),
                          COLOR_0=add(np.round(np.clip(c, 0, 1) * 65535).astype('<u2'), 'VEC4', 5123, 34962, normalized=True),
                          JOINTS_0=add(j.astype('u1'), 'VEC4', 5121, 34962), WEIGHTS_0=add(share.astype('u1'), 'VEC4', 5121, 34962, normalized=True))
        views[accessors[attributes['NORMAL']]['bufferView']]['byteStride'] = 4
        meshes.append(dict(name=name, primitives=[dict(attributes=attributes, indices=add(f.reshape(-1).astype('<u4'), 'SCALAR', 5125, 34963))]))
        roots.append(len(nodes))
        nodes.append(dict(name=name, mesh=len(meshes) - 1, skin=0))
    for name, v, f in shells:
        meshes.append(dict(name='hit ' + name, primitives=[dict(attributes=dict(POSITION=points(v)), indices=add(f.reshape(-1).astype('<u4'), 'SCALAR', 5125, 34963))]))
        roots.append(len(nodes))
        nodes.append(dict(name='hit ' + name, mesh=len(meshes) - 1))
    animations = []
    for title, times, turns, moves in clips:
        clock = add(times.astype('<f4'), 'SCALAR', 5126, min=[float(np.float32(times[0]))], max=[float(np.float32(times[-1]))])
        samplers, channels = [], []
        for path, kind, keys in (('rotation', 'VEC4', turns), ('translation', 'VEC3', moves)):
            for bone, data in keys.items():
                samplers.append(dict(input=clock, output=add(np.asarray(data).astype('<f4'), kind, 5126), interpolation='LINEAR'))
                channels.append(dict(sampler=len(samplers) - 1, target=dict(node=names.index(bone), path=path)))
        animations.append(dict(name=title, samplers=samplers, channels=channels))
    blob += b'\0' * (-len(blob) % 4)
    doc = json.dumps(dict(asset=dict(version='2.0', generator='Ballistics Toolkit'), scene=0, scenes=[dict(nodes=roots)], nodes=nodes, meshes=meshes, skins=[skin],
                          animations=animations, accessors=accessors, bufferViews=views,
                          buffers=[dict(byteLength=len(blob))]), separators=(',', ':')).encode()
    doc += b' ' * (-len(doc) % 4)
    out.write_bytes(struct.pack('<III', 0x46546C67, 2, 28 + len(doc) + len(blob)) + struct.pack('<II', len(doc), 0x4E4F534A) + doc +
                    struct.pack('<II', len(blob), 0x004E4942) + blob)


def shell(job):
    name, shape, lo, hi, step, count = job
    return (name, *simplify(*surface(shape, lo, hi, step), count, np.ones(99999)))


def shells(run):
    """Closed shells for bullets, one for each bone worth hitting. They overlap at the joints, so nothing slips between."""
    lo, hi = V(-0.26, -0.03, -0.66), V(0.26, 0.83, 1.02)
    jobs = [('body', torso, lo, hi, 0.030, 300), ('head', head_shell, lo, hi, 0.020, 320)]
    for s, name in ((1, 'earL'), (-1, 'earR')):
        jobs.append((name, EARS[s], V(s * 0.09 - 0.08, 0.58, 0.48), V(s * 0.09 + 0.08, 0.80, 0.62), 0.009, 36))
    for name, (points, s) in LEGS.items():
        for i, part in enumerate(PARTS[:3]):
            a, b = points[i] * V(s, 1, 1), points[i + 1] * V(s, 1, 1)
            jobs.append((name + part, Piece(points, s, i), np.minimum(a, b) - 0.17, np.maximum(a, b) + 0.17, 0.014, (110, 44, 36)[i]))
    out = list(run.map(shell, jobs))
    for name, (points, s) in LEGS.items():
        x, z = s * points[3][0], points[3][2] + 0.026
        box = np.array([(x + i * 0.038, j, z + k * 0.046) for i in (-1, 1) for j in (0, 0.075) for k in (-1, 1)])
        out.append((name + 'Hoof', box, np.array([(0, 1, 3), (0, 3, 2), (4, 6, 7), (4, 7, 5), (0, 4, 5), (0, 5, 1), (2, 3, 7), (2, 7, 6), (0, 2, 6), (0, 6, 4), (1, 5, 7), (1, 7, 3)])))
    return out


def head_shell(p):
    return join(skull(p), ellipsoid(p, (0, 0.400, 0.956), (0.043, 0.037, 0.014)), 0.01)


def ear_left(p):
    return ear(p, 1)


def ear_right(p):
    return ear(p, -1)


EARS = {1: ear_left, -1: ear_right}


class Piece:
    """One part of a leg, in a form that can be sent to the worker processes"""

    def __init__(self, points, s, part):
        self.front, self.s, self.part = points is FRONT, s, part

    def __call__(self, p):
        return leg(p, FRONT if self.front else BACK, self.s, self.part)


def hide():
    """The skin, finely meshed and thinned out for a near and a far look"""
    v, f = surface(hog, V(-0.22, -0.01, -0.64), V(0.22, 0.80, 0.99), 0.0125)
    print('sculpted', len(v), 'points', len(f), 'triangles')
    keep = lambda v, much: 1 + much * (7 * smooth(0.56, 0.66, v[:, 2]) + 5 * smooth(0.36, 0.26, v[:, 1]))  # Hold the detail in the face and legs
    v, f = simplify(v, f, 6500, keep(v, 1))
    return v, f, *simplify(v, f, 1500, keep(v, 0.4))


def dress(v, f, hair):
    """Color, bones, bare parts and bristles for a skin"""
    n = normals(v, hog, 0.002)
    parts = [(v, n, painted(v, n), f, *weights(v))] + [(a, b, c, d, *bound(len(a), bone)) for a, b, c, d, bone in bare_parts()]
    if hair: parts.append(bristles(v, f, hair))
    faces, base = [], 0
    for p in parts:
        faces.append(p[3] + base)
        base += len(p[0])
    col = lambda i: np.concatenate([p[i] for p in parts])
    return col(0), col(1), col(2), np.concatenate(faces), col(4), col(5)


def main():
    with ProcessPoolExecutor(4) as pool:
        skin = pool.submit(hide)
        hit = shells(pool)
        v, f, far_v, far_f = skin.result()
        near, far = pool.submit(dress, v, f, 15000), pool.submit(dress, far_v, far_f, 0)
        near, far = near.result(), far.result()
    write(OUT, BONES, [('near', *near), ('far', *far)], hit, [walk(), run(), down()])
    print('wrote', OUT.name, OUT.stat().st_size // 1024, 'KB; near', len(near[3]), 'far', len(far[3]), 'hit', sum(len(h[2]) for h in hit), 'triangles in', len(hit), 'shells; height', round(float(v[:, 1].max()), 3), 'length',
          round(float(v[:, 2].max() - v[:, 2].min()), 3))


if __name__ == '__main__':
    main()
