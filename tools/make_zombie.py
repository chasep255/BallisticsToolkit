#!/usr/bin/env python3
"""
Sculpt the steel sim's zombie, teach it to shamble and fall, and write web/models/zombie.glb.

Built with the tools of the prairie dog and the hog. It should never pass for a living person, at any
distance: green rotten skin, glowing eyes, bare skull and teeth, ribs showing, one arm down to the
bone, and a hunched walk with the arms held out. Needs numpy and scipy only.

Units are meters, y is up, it stands on y = 0 and looks toward +z. The file holds "near" and "far",
skinned to the same bones, and a "hit <bone>" shell for each bone that bullets can strike.
Clips: "walk" covers the ground at WALK_SPEED, "fallBack" and "fallFront" end lying on the ground.
Vertex color alpha tells the parts apart: see SHIRT and the rest below.
"""
from concurrent.futures import ProcessPoolExecutor
from functools import partial
from pathlib import Path

import numpy as np
from scipy.spatial.transform import Rotation as R

from make_hog import ball, horn, write
from make_prairie_dog import V, ellipsoid, join, limb, normals, rng, simplify, smooth, surface
from make_prairie_dog import noise as noise_at

OUT = Path(__file__).resolve().parent.parent / 'web/models/zombie.glb'
SHIRT, TROUSERS, SKIN, BONE, HAIR, EYE = 1.0, 0.8, 0.6, 0.4, 0.2, 0.0

# ---- Skeleton, arms held a little out from the body ----

WALK_SPEED = 0.65  # m/s, ZOMBIE_CONFIG.walkingSpeed
RUN_SPEED = 2.3  # m/s, ZOMBIE_CONFIG.runningSpeed
ARM = [V(0.185, 1.435, -0.010), V(0.335, 1.175, -0.020), V(0.470, 0.941, 0.000), V(0.560, 0.785, 0.010)]  # Shoulder, elbow, wrist, knuckles
LEG = [V(0.095, 0.930, 0.000), V(0.105, 0.500, 0.015), V(0.105, 0.085, -0.020), V(0.110, 0.015, 0.120)]  # Hip, knee, ankle, ball of the foot
BONES = [('hips', None, V(0, 0.95, 0)), ('spine', 'hips', V(0, 1.08, 0)), ('chest', 'spine', V(0, 1.24, -0.010)), ('head', 'chest', V(0, 1.53, -0.010)), ('jaw', 'head', V(0, 1.648, 0.000))]
for side, s in (('L', 1), ('R', -1)):
    BONES += [('arm' + side, 'chest', ARM[0] * V(s, 1, 1)), ('fore' + side, 'arm' + side, ARM[1] * V(s, 1, 1)), ('hand' + side, 'fore' + side, ARM[2] * V(s, 1, 1)),
              ('thigh' + side, 'hips', LEG[0] * V(s, 1, 1)), ('shin' + side, 'thigh' + side, LEG[1] * V(s, 1, 1)), ('foot' + side, 'shin' + side, LEG[2] * V(s, 1, 1))]
NAMES = [b[0] for b in BONES]
AT = {b[0]: b[2] for b in BONES}
SIDE = {1: 'L', -1: 'R'}
flip = lambda p, s: p * V(s, 1, 1)


# ---- Shapes ----

def noise(p, size):
    return noise_at(p.reshape(-1, 3), size).reshape(p.shape[:-1])


def carve(d, hole, k):
    return -join(-d, hole, k)


def pelvis(p):
    return ellipsoid(p, (0, 0.960, 0), (0.148, 0.120, 0.104))


def belly(p):
    return ellipsoid(p, (0, 1.120, 0), (0.126, 0.170, 0.088))


def ribcage(p):
    d = join(ellipsoid(p, (0, 1.310, -0.010), (0.160, 0.190, 0.112)), limb(p, (-0.150, 1.435, -0.015), (0.150, 1.435, -0.015), 0.056, 0.056), 0.05)
    for s in (-1, 1): d = join(d, limb(p, (0, 1.520, -0.015), (s * 0.130, 1.455, -0.015), 0.038, 0.040), 0.03)
    return d


def trunk(p):
    return join(join(ribcage(p), belly(p), 0.06), pelvis(p), 0.06)


def head(p):
    d = join(ellipsoid(p, (0, 1.718, -0.018), (0.082, 0.098, 0.106)), limb(p, (0, 1.680, 0.032), (0, 1.622, 0.046), 0.066, 0.047), 0.03)
    d = join(d, limb(p, (-0.042, 1.716, 0.078), (0.042, 1.716, 0.078), 0.017, 0.017), 0.015)  # Brow
    for s in (-1, 1):
        d = join(d, ellipsoid(p, (s * 0.056, 1.664, 0.056), (0.019, 0.014, 0.026)), 0.012)  # Cheekbone
        d = carve(d, ellipsoid(p, (s * 0.034, 1.690, 0.096), (0.023, 0.020, 0.030)), 0.008)  # Sunken eye
        d = carve(d, ellipsoid(p, (s * 0.068, 1.628, 0.046), (0.016, 0.026, 0.030)), 0.015)  # Hollow cheek
    d = carve(d, join(ellipsoid(p, (-0.007, 1.653, 0.102), (0.007, 0.015, 0.024)), ellipsoid(p, (0.007, 1.653, 0.102), (0.007, 0.015, 0.024)), 0.003), 0.004)  # No nose
    d = join(d, ellipsoid(p, (0.084, 1.682, -0.012), (0.009, 0.027, 0.017)), 0.008)  # The one ear left
    d = d + 0.004 * smooth(0.006, -0.006, bald(p))  # Skin gone here
    d = join(d, limb(p, (0, 1.455, -0.020), (0, 1.640, -0.030), 0.050, 0.046), 0.02)
    for s in (-1, 1): d = join(d, limb(p, (s * 0.018, 1.480, 0.025), (s * 0.052, 1.650, -0.020), 0.013, 0.012), 0.012)  # Cords of the neck
    return d


def bald(p):
    """Negative where the skull shows: over the right side of the crown, down to the eye"""
    return np.linalg.norm((p - V(-0.060, 1.775, 0.030)) / V(1, 1.15, 1.1), axis=-1) - 0.066 + 0.020 * (noise(p, 0.022) - 0.5)


def jaw(p):
    d = limb(p, (-0.024, 1.578, 0.078), (0.024, 1.578, 0.078), 0.016, 0.016)
    for s in (-1, 1): d = join(d, join(limb(p, (s * 0.058, 1.648, 0.002), (s * 0.052, 1.598, 0.014), 0.012, 0.014), limb(p, (s * 0.052, 1.598, 0.014), (s * 0.024, 1.578, 0.076), 0.014, 0.015), 0.008), 0.010)
    return d


def ragged(angle, seed):
    """A torn edge, in and out by up to 1"""
    return 0.55 * np.sin(5 * angle + seed) + 0.30 * np.sin(11 * angle + 2.1 * seed) + 0.25 * (2 * np.abs((angle * 2.9 + seed) % 1 - 0.5) - 0.5)


HOLE = V(0.075, 1.235, 0.105)


def torn(p):
    """Negative in the hole over the ribs"""
    return ellipsoid(p, tuple(HOLE), (0.092, 0.118, 0.062)) + 0.018 * (noise(p, 0.030) - 0.5)


def sleeve(p, s):
    a, b = flip(ARM[0], s), flip(ARM[1], s)
    along = (p - a) @ (b - a) / ((b - a) @ (b - a))
    end = 0.90 if s > 0 else 0.42
    cut = along - end + 0.10 * ragged(np.arctan2(p[..., 2], p[..., 1] - 1.3), 1.0 + s)
    return np.maximum(limb(p, a, b, 0.061, 0.058), cut * 0.28)


def shirt(p):
    d = trunk(p)
    for s in (-1, 1): d = join(d, limb(p, (s * 0.092, 0.960, 0), (s * 0.096, 0.820, 0.004), 0.092, 0.094), 0.05)  # Hangs over the hips
    d = d - 0.013 - 0.016 * (noise(p * V(1, 0.45, 1), 0.060) - 0.5)
    for s in (-1, 1): d = join(d, sleeve(p, s), 0.025)
    a = np.arctan2(p[..., 2], p[..., 0])
    d = np.maximum(d, 0.865 + 0.035 * ragged(a, 0.4) - p[..., 1])
    d = np.maximum(d, (p[..., 1] - 1.497 - 0.5 * np.abs(p[..., 0]) * (p[..., 1] > 1.6)) * 0.9)
    return np.maximum(d, -torn(p))


def trousers(p):
    d = join(pelvis(p) - 0.006, limb(p, (0, 1.000, 0), (0, 1.030, 0), 0.10, 0.10), 0.03)
    for s in (-1, 1):
        hip, knee, ankle, _ = (flip(q, s) for q in LEG)
        leg = join(limb(p, hip, knee, 0.088, 0.064), limb(p, knee, ankle, 0.062, 0.060), 0.02)
        a = np.arctan2(p[..., 2], p[..., 0] - s * 0.105)
        d = join(d, np.maximum(leg, (0.170 if s > 0 else 0.370) + 0.040 * ragged(a, 2.0 + s) - p[..., 1]), 0.018)
    return d - 0.014 * (noise(p * V(1, 0.5, 1), 0.050) - 0.5)


def foot(s, p):
    _, knee, ankle, ball_ = (flip(q, s) for q in LEG)
    d = join(limb(p, knee, ankle, 0.046, 0.031), ellipsoid(p, tuple(knee + V(0, -0.120, -0.022)), (0.040, 0.110, 0.042)), 0.03)
    d = join(d, limb(p, ankle + V(0, -0.045, -0.020), ankle + V(0, -0.035, 0.030), 0.034, 0.036), 0.025)
    d = join(d, limb(p, ankle + V(0, -0.030, 0.030), ball_ + V(0, 0.015, 0), 0.036, 0.030), 0.02)
    for i in range(5):
        x = ball_[0] + s * (i - 1.8) * -0.016
        d = join(d, limb(p, (x, 0.020, 0.125), (x, 0.014, 0.185 - 0.008 * abs(i - 0.5)), 0.012, 0.009 if i else 0.012), 0.008)
    return np.maximum(d, 0.001 - p[..., 1])


DOWN = (ARM[2] - ARM[1]) / np.linalg.norm(ARM[2] - ARM[1])
PALM = V(-DOWN[1], DOWN[0], 0) * -1  # Toward the body


def fingers(s):
    """Base, middle and tip of each finger, long and clawed"""
    out = []
    for i in range(4):
        base = ARM[2] + DOWN * 0.088 + V(0, 0, 0.034 - 0.022 * i)
        mid = base + DOWN * (0.050 - 0.004 * abs(i - 1)) + PALM * 0.008 + V(0, 0, 0.004 * (1.5 - i))
        out.append((base, mid, mid + DOWN * 0.040 + PALM * 0.026))
    base = ARM[2] + DOWN * 0.030 + V(0, 0, 0.030)
    out.append((base, base + DOWN * 0.035 + V(0, 0, 0.034), base + DOWN * 0.072 + V(0, 0, 0.044) + PALM * 0.014))
    return [tuple(flip(q, s) for q in f) for f in out]


def hand(s, p, thin=1.0):
    wrist = flip(ARM[2], s)
    down = flip(DOWN, s)
    d = limb(p, wrist, wrist + down * 0.030, 0.023 * thin, 0.026 * thin)
    for i, (a, b, c) in enumerate(fingers(s)):
        r = 0.0095 * thin
        if i < 4: d = join(d, limb(p, wrist + down * 0.015 + (a - wrist) * 0.1, a, 0.017 * thin, 0.014 * thin), 0.010)
        d = join(d, join(limb(p, a, b, r * 1.15, r), limb(p, b, c, r, r * 0.7), 0.003), 0.008)
    return d


def arm(s, p):
    """Skin all the way on the left. On the right it ends below the shoulder and the bones come out"""
    a, b, c, _ = (flip(q, s) for q in ARM)
    if s > 0:
        d = join(limb(p, a, b, 0.046, 0.038), limb(p, b, c, 0.039, 0.024), 0.02)
        return join(d, hand(s, p), 0.012)
    along = (p - a) @ (b - a) / ((b - a) @ (b - a))
    return np.maximum(limb(p, a, b, 0.046, 0.040), (along - 0.80 + 0.12 * ragged(np.arctan2(p[..., 2], p[..., 1] - 1.3), 3.0)) * 0.28)


def bare_arm(p):
    """The right arm from above the elbow down, just bones"""
    a, b, c, _ = (flip(q, -1) for q in ARM)
    out, off = (b - a) / np.linalg.norm(b - a), V(0, 0, 0.013)
    d = join(limb(p, a + out * 0.15, b - out * 0.015, 0.016, 0.016), limb(p, b - off * 1.3, b + off * 1.3, 0.020, 0.020), 0.012)
    d = join(d, join(limb(p, b + off, c + off, 0.013, 0.011), limb(p, b - off, c - off, 0.014, 0.010), 0.002), 0.006)
    return join(d, hand(-1, p, 0.72), 0.006)


def whole(p):
    d = np.minimum(np.minimum(head(p), shirt(p)), trousers(p))
    for s in (-1, 1): d = np.minimum(d, np.minimum(arm(s, p), foot(s, p)))
    return np.minimum(d, bare_arm(p))


# ---- Which bones carry each point ----

SPANS = {'hips': ((0, 0.90, 0), (0, 1.02, 0), 0.13), 'spine': ((0, 1.08, 0), (0, 1.20, 0), 0.11), 'chest': ((0, 1.28, -0.01), (0, 1.47, -0.015), 0.13),
         'head': ((0, 1.60, -0.02), (0, 1.72, 0), 0.08), 'jaw': ((0, 1.60, 0.02), (0, 1.58, 0.08), 0.02)}
for s, side in SIDE.items():
    a, b, c, d = (flip(q, s) for q in ARM)
    SPANS.update({'arm' + side: (a, b, 0.045), 'fore' + side: (b, c, 0.032), 'hand' + side: (c, d, 0.03)})
    a, b, c, d = (flip(q, s) for q in LEG)
    SPANS.update({'thigh' + side: (a, b, 0.075), 'shin' + side: (b, c, 0.05), 'foot' + side: (c, d, 0.035)})


def weights(v, allowed, soft=0.016):
    d = np.stack([limb(v, *SPANS[n][:2], SPANS[n][2], SPANS[n][2]) for n in allowed], 1)
    w = np.exp(-(d - d.min(1)[:, None]) / soft)
    full = np.zeros((len(v), len(NAMES)))
    for k, n in enumerate(allowed): full[:, NAMES.index(n)] = w[:, k]
    best = np.argsort(-full, 1)[:, :4]
    top = np.take_along_axis(full, best, 1)
    top[top < 0.02 * top[:, :1]] = 0
    return best.astype('u1'), top / top.sum(1)[:, None]


# ---- Paint, linear colors ----

def painter(base):
    c = base.copy()

    def paint(color, amount):
        c[:] += (V(*color) - c) * np.clip(amount, 0, 1)[:, None]
    return c, paint


def rot(p):
    """Green skin gone bad: dark blotches, yellow patches, purple bruises, veins and sores"""
    c, paint = painter(np.tile(V(0.150, 0.270, 0.085), (len(p), 1)))
    blotch, fine = noise(p, 0.060), noise(p + 2.3, 0.018)
    paint((0.060, 0.125, 0.045), smooth(0.52, 0.75, blotch) * 0.9)
    paint((0.300, 0.330, 0.090), smooth(0.45, 0.22, noise(p + 5.1, 0.050)) * 0.7)
    paint((0.110, 0.060, 0.090), smooth(0.66, 0.82, noise(p + 9.7, 0.045)) * 0.8)
    paint((0.035, 0.075, 0.040), smooth(0.030, 0.010, np.abs(noise(p + 4.4, 0.038) - 0.5)) * 0.75)  # Veins
    paint((0.080, 0.018, 0.012), smooth(0.80, 0.88, fine) * 0.9)
    return c * (0.75 + 0.5 * noise(p + 7.0, 0.010))[:, None]


def old_bone(p):
    c = np.tile(V(0.560, 0.500, 0.340), (len(p), 1)) * (0.65 + 0.6 * noise(p, 0.016))[:, None]
    return c + (V(0.170, 0.095, 0.045) - c) * (0.75 * smooth(0.50, 0.85, noise(p + 3.0, 0.030)))[:, None]


def dirt(p, c, paint):
    paint((0.060, 0.045, 0.028), smooth(0.50, 0.80, noise(p + 1.3, 0.090)) * 0.75)
    paint((0.022, 0.105, 0.008), smooth(0.66, 0.80, noise(p + 6.1, 0.110)) * 0.85)  # Its blood is green


def paint_head(p, n):
    c, paint = painter(rot(p))
    eye = np.linalg.norm((np.stack([np.abs(p[:, 0]), p[:, 1], p[:, 2]], 1) - V(0.034, 1.690, 0.078)) / V(1.15, 1, 1.3), axis=1)
    paint((0.012, 0.012, 0.010), smooth(0.034, 0.020, eye))
    paint((0.020, 0.010, 0.008), smooth(0.020, 0.012, np.linalg.norm((p - V(0, 1.653, 0.086)) / V(1, 1.3, 1.5), axis=1)))
    mouth = smooth(1.624, 1.612, p[:, 1]) * smooth(0.030, 0.050, p[:, 2])
    paint((0.012, 0.045, 0.006), mouth)
    edge = bald(p)
    paint((0.030, 0.120, 0.008), smooth(0.010, 0.002, edge))
    skull = smooth(0.0005, -0.0035, edge)[:, None]
    return c + (old_bone(p) - c) * skull, np.where(skull[:, 0] > 0.5, BONE, SKIN)


def paint_jaw(p, n):
    c, paint = painter(rot(p))
    paint((0.012, 0.045, 0.006), smooth(1.584, 1.592, p[:, 1]) * smooth(0.2, 0.7, n[:, 1]))
    return c, np.full(len(p), SKIN)


def paint_skin(p, n):
    c, paint = painter(rot(p))
    paint((0.045, 0.040, 0.030), smooth(0.10, 0.02, p[:, 1]) * 0.7)  # Dirty feet
    return c, np.full(len(p), SKIN)


def paint_stump(p, n):
    c, paint = painter(rot(p))
    a, b = flip(ARM[0], -1), flip(ARM[1], -1)
    paint((0.028, 0.130, 0.008), smooth(0.58, 0.72, (p - a) @ (b - a) / ((b - a) @ (b - a))))
    return c, np.full(len(p), SKIN)


def paint_shirt(p, n):
    c, paint = painter(np.tile(V(0.50, 0.50, 0.50), (len(p), 1)) * (0.75 + 0.5 * noise(p * V(1, 0.4, 1), 0.030))[:, None])
    dirt(p, c, paint)
    near = torn(p)
    paint((0.028, 0.130, 0.008), smooth(0.030, 0.008, near) * (0.5 + noise(p, 0.02)))
    flesh = smooth(0.0045, 0.0015, near)
    paint((0.012, 0.060, 0.006), flesh)
    return c, np.where(flesh > 0.5, SKIN, SHIRT)


def paint_trousers(p, n):
    c, paint = painter(np.tile(V(0.50, 0.50, 0.50), (len(p), 1)) * (0.75 + 0.5 * noise(p * V(1, 0.4, 1), 0.026))[:, None])
    dirt(p, c, paint)
    paint((0.070, 0.052, 0.032), smooth(0.55, 0.20, p[:, 1]) * 0.6)
    return c, np.full(len(p), TROUSERS)


def paint_bone(p, n):
    return old_bone(p), np.full(len(p), BONE)


# ---- Small hard parts ----

def small_parts():
    """Eyes, teeth, ribs and claws: (points, normals, faces, color, kind, bone)"""
    out = []
    add = lambda mesh, color, kind, bone: out.append((*mesh, color, kind, bone))
    for s in (-1, 1): add(ball((s * 0.034, 1.690, 0.079), (0.0155,) * 3, 7, 12), (0.95, 0.80, 0.10), EYE, 'head')
    white = (0.50, 0.44, 0.24)
    for i in range(9):  # Long crooked teeth
        a = (i - 4) * 0.27
        x, z = 0.040 * np.sin(a), 0.052 + 0.040 * np.cos(a)
        long = 0.019 + 0.008 * rng.random()
        if i != 2: add(horn([(x, 1.622, z - 0.003), (x, 1.614 - long * 0.5, z), (x * 0.98, 1.614 - long, z - 0.002)], [0.0052, 0.0046, 0.0012], 6), white, BONE, 'head')
        x, z = 0.034 * np.sin(a), 0.050 + 0.036 * np.cos(a)
        if i != 5: add(horn([(x, 1.584, z - 0.002), (x, 1.592 + long * 0.4, z), (x, 1.590 + long * 0.8, z - 0.001)], [0.0048, 0.0042, 0.0012], 6), white, BONE, 'jaw')
    for y in np.linspace(1.150, 1.345, 6):  # Ribs across the hole
        path = []
        for a in np.radians(np.linspace(-14, 92, 11)):
            r = np.linspace(0.02, 0.24, 300)
            ray = np.stack([r * np.sin(a), np.full(300, y - 0.045 * np.sin(a) ** 2 + 0.018 * np.cos(a)), r * np.cos(a) - 0.008], 1)
            path.append(ray[np.argmax(trunk(ray) > 0.004)])
        add(horn(path, [0.0085] * 11, 7), (0.52, 0.46, 0.30), BONE, 'chest' if y > 1.2 else 'spine')
    for s, side in SIDE.items():
        for a, b, c in fingers(s):  # Claws
            way = (c - b) / np.linalg.norm(c - b)
            add(horn([c - way * 0.006, c + way * 0.008, c + way * 0.024], [0.0062, 0.0050, 0.0006], 6), (0.035, 0.030, 0.018), BONE, 'hand' + side)
    return out


def strands(count):
    """What is left of the hair: long thin locks hanging from the back and the left side"""
    d = rng.normal(size=(count * 6, 3))
    d /= np.linalg.norm(d, axis=1)[:, None]
    p = V(0, 1.718, -0.018) + d * V(0.084, 0.100, 0.108)
    ok = (d[:, 1] > -0.25) & (p[:, 2] < 0.045) & (bald(p) > 0.012) & (noise(p, 0.030) > 0.47)
    p, d = p[ok][:count], d[ok][:count]
    m = len(p)
    way = d * 0.55 + V(0, -0.9, -0.15) + rng.normal(0, 0.22, (m, 3))
    way /= np.linalg.norm(way, axis=1)[:, None]
    side = np.cross(way, d)
    side /= np.maximum(np.linalg.norm(side, axis=1), 1e-6)[:, None]
    wide, long = 0.0030 + 0.003 * rng.random((m, 1)), 0.05 + 0.08 * rng.random((m, 1))
    v = np.stack([p - side * wide, p + side * wide, p + way * long + d * 0.01], 1).reshape(-1, 3)
    return v, np.repeat(d, 3, 0), np.arange(3 * m).reshape(-1, 3)


# ---- Poses ----

def frame(way, pole):
    z = way / np.linalg.norm(way)
    x = pole - (pole @ z) * z
    x /= np.linalg.norm(x)
    return np.stack([x, np.cross(z, x), z], 1)


def aim(rest, new):
    """The shortest turn from one direction to another"""
    a, b = rest / np.linalg.norm(rest), new / np.linalg.norm(new)
    axis, c = np.cross(a, b), a @ b
    return R.from_rotvec(axis / max(np.linalg.norm(axis), 1e-9) * np.arccos(np.clip(c, -1, 1)))


def turned(x=0, y=0, z=0):
    return R.from_euler('yxz', [y, x, z])


def upper(pose, lean, sway, nod, tilt, gape, left, right):
    """Everything above the hips. left and right: where the upper arm, forearm and hand point, seen from the chest"""
    pose['spine'] = turned(lean * 0.5, sway * 0.4, sway * 0.3)
    pose['chest'] = turned(lean * 0.5, sway * 0.8, sway * 0.3)
    pose['head'] = turned(nod, -sway, tilt)
    pose['jaw'] = turned(gape)
    for s, side, ways in ((1, 'L', left), (-1, 'R', right)):
        last = R.identity()
        for bone, (i, j), way in zip(('arm', 'fore', 'hand'), ((0, 1), (1, 2), (2, 3)), ways):
            world = aim(flip(ARM[j] - ARM[i], s), V(*way))
            pose[bone + side] = last.inv() * world
            last = world


def place(pose, root):
    """Where each bone ends up: turn and origin"""
    world = {}
    for name, parent, at in BONES:
        turn = pose.get(name, R.identity())
        if parent is None: world[name] = (turn, np.array(root, float))
        else:
            pt, po = world[parent]
            world[name] = (pt * turn, po + pt.apply(at - AT[parent]))
    return world


def walk(frames=40, cycle=1.30):
    """A limp: the left leg steps, the right is dragged along with the foot turned out"""
    hips, root, keys, worst = [], [], {n: [] for n in NAMES}, 0
    for t in np.arange(frames + 1) / frames:
        w = 2 * np.pi * t
        pose = {'hips': turned(0.10, 0.10 * np.cos(w), 0.055 * np.sin(w + 0.3))}
        at = V(0.022 * np.sin(w + 0.3), 0.868 + 0.016 * np.cos(2 * w) - 0.014 * np.cos(w), 0)
        reach = 0.07 * np.sin(w)
        upper(pose, 0.62 + 0.05 * np.cos(2 * w), 0.16 * np.sin(w), -0.42 + 0.06 * np.sin(w + 1), 0.30 + 0.08 * np.sin(w + 0.6), 0.36 + 0.12 * np.sin(w * 2),
              ((0.22, 0.42 + reach, 0.90), (-0.05, 0.62 + reach, 0.78), (-0.10, 0.05 + 2 * reach, 0.99)),
              ((-0.34, 0.12 - reach, 0.90), (0.10, 0.50 - reach, 0.86), (0.05, -0.35 - 2 * reach, 0.93)))
        world = place(pose, at)
        for s, side, lands, down, lift, out in ((1, 'L', 0.0, 0.60, 0.085, 0.10), (-1, 'R', 0.52, 0.66, 0.022, 0.55)):
            u, stride = (t - lands) % 1, WALK_SPEED * cycle * down
            if u < down:
                g = u / down
                z, up, roll = stride * (0.5 - g), 0, 0.60 * max(0, (g - 0.62) / 0.38) ** 2
            else:
                g = (u - down) / (1 - down)
                slip = -stride / down * (1 - down)  # Leaves and meets the ground at the speed of the ground
                z = (2 * g ** 3 - 3 * g ** 2 + 1) * -stride / 2 + (g ** 3 - 2 * g ** 2 + g) * slip + (3 * g ** 2 - 2 * g ** 3) * stride / 2 + (g ** 3 - g ** 2) * slip
                up, roll = lift * np.sin(np.pi * g) ** 1.2, 0.60 * (1 - g) ** 1.3 * (1 + 1.3 * g) * (1 - g ** 4) + (0.25 * np.sin(np.pi * g) if s < 0 else 0)
            turn = R.from_euler('y', s * out) * R.from_euler('x', roll)
            ball_ = V(s * (0.100 if s > 0 else 0.125), 0.015 + up, z + 0.055)
            ankle = ball_ + turn.apply(flip(LEG[2] - LEG[3], s))
            pt, hip = world['hips'][0], world['hips'][0].apply(flip(LEG[0], s) - AT['hips']) + world['hips'][1]
            thigh, shin, short = two_bones(hip, ankle, V(s * np.sin(out) * 0.7, 0, 1), LEG, s)
            worst = max(worst, short)
            pose['thigh' + side], pose['shin' + side], pose['foot' + side] = pt.inv() * thigh, thigh.inv() * shin, shin.inv() * turn
        root.append(at)
        for n in NAMES: keys[n].append(pose[n].as_quat())
    print('walk: legs over-reach by', round(worst * 1000, 1), 'mm')
    return 'walk', np.arange(frames + 1) / frames * cycle, steady(keys), {'hips': np.array(root)}


def run(frames=32, cycle=0.62):
    """Angry: thrown forward with both arms out, and still favoring the right leg"""
    root, keys, worst = [], {n: [] for n in NAMES}, 0
    for t in np.arange(frames + 1) / frames:
        w = 2 * np.pi * t
        pose = {'hips': turned(0.20, 0.16 * np.cos(w), 0.05 * np.sin(w + 0.3))}
        at = V(0.018 * np.sin(w + 0.3), 0.850 + 0.026 * np.cos(2 * w - 1.9) - 0.010 * np.cos(w), 0)
        reach = 0.14 * np.sin(w)
        upper(pose, 0.58 + 0.05 * np.cos(2 * w), 0.20 * np.sin(w), -0.55 + 0.05 * np.sin(2 * w + 1), 0.16 + 0.10 * np.sin(w + 0.6), 0.55 + 0.12 * np.sin(w * 2),
              ((0.20, 0.30 + reach, 0.93), (-0.08, 0.42 + reach, 0.88), (-0.05, 0.10 + 2 * reach, 0.99)),
              ((-0.24, 0.16 - reach, 0.94), (0.08, 0.34 - reach, 0.90), (0.05, -0.15 - 2 * reach, 0.97)))
        world = place(pose, at)
        for s, side, lands, down, lift, out in ((1, 'L', 0.0, 0.38, 0.20, 0.06), (-1, 'R', 0.53, 0.40, 0.10, 0.30)):
            u, stride = (t - lands) % 1, RUN_SPEED * cycle * down
            if u < down:
                g = u / down
                z, up, roll = stride * (0.5 - g), 0, 0.85 * max(0, (g - 0.45) / 0.55) ** 1.6
            else:
                g = (u - down) / (1 - down)
                slip = -stride / down * (1 - down)  # Leaves and meets the ground at the speed of the ground
                z = (2 * g ** 3 - 3 * g ** 2 + 1) * -stride / 2 + (g ** 3 - 2 * g ** 2 + g) * slip + (3 * g ** 2 - 2 * g ** 3) * stride / 2 + (g ** 3 - g ** 2) * slip
                up, roll = lift * np.sin(np.pi * g ** 0.85) ** 1.2, 0.85 * (1 - g) ** 1.1 * (1 + 1.1 * g) * (1 - g ** 4)
            turn = R.from_euler('y', s * out) * R.from_euler('x', roll)
            ball_ = V(s * 0.095, 0.015 + up, z + 0.02)
            ankle = ball_ + turn.apply(flip(LEG[2] - LEG[3], s))
            pt, hip = world['hips'][0], world['hips'][0].apply(flip(LEG[0], s) - AT['hips']) + world['hips'][1]
            thigh, shin, short = two_bones(hip, ankle, V(s * np.sin(out) * 0.7, 0, 1), LEG, s)
            worst = max(worst, short)
            pose['thigh' + side], pose['shin' + side], pose['foot' + side] = pt.inv() * thigh, thigh.inv() * shin, shin.inv() * turn
        root.append(at)
        for n in NAMES: keys[n].append(pose[n].as_quat())
    print('run: legs over-reach by', round(worst * 1000, 1), 'mm')
    return 'run', np.arange(frames + 1) / frames * cycle, steady(keys), {'hips': np.array(root)}


def two_bones(start, end, pole, rest, s):
    """Turns for an upper and lower limb so that it reaches from start to end, bent toward pole. Also how far it falls short."""
    u, l = rest[1] - rest[0], rest[2] - rest[1]
    a, b, gap = np.linalg.norm(u), np.linalg.norm(l), end - start
    far = np.linalg.norm(gap)
    reach = min(far, (a + b) * 0.999)
    bend = np.arccos(np.clip((a * a + reach * reach - b * b) / (2 * a * reach), -1, 1))
    f = frame(gap, pole)
    middle = start + a * (f[:, 2] * np.cos(bend) + f[:, 0] * np.sin(bend))
    at_rest = V(0, 0, 1)
    return (R.from_matrix(frame(middle - start, pole) @ frame(flip(u, s), at_rest).T), R.from_matrix(frame(end - middle, pole) @ frame(flip(l, s), at_rest).T), far - reach)


def steady(keys):
    """Neighboring quaternions on the same side, so nothing spins the long way round"""
    out = {}
    for n, q in keys.items():
        q = np.array(q)
        for i in range(1, len(q)):
            if q[i] @ q[i - 1] < 0: q[i] *= -1
        out[n] = q
    return out


def fall(name, seconds, marks, frames=36):
    """Poses blended along a list of (time, pitch, lean, nod, tilt, thighs, knees, feet, left arm, right arm). The lowest point always rests on the ground."""
    times = np.array([m[0] for m in marks])
    table = np.array([np.r_[m[1:8], np.ravel(m[8]), np.ravel(m[9])] for m in marks], float)
    root, keys, feet = [], {n: [] for n in NAMES}, None
    for t in np.linspace(0, 1, frames + 1):
        i = min(np.searchsorted(times, t, side='right') - 1, len(times) - 2)
        u = (t - times[i]) / (times[i + 1] - times[i])
        m = table[i] + (table[i + 1] - table[i]) * (u * u * (3 - 2 * u) if i == 0 else u ** 1.5 if i == len(times) - 2 else u)
        pose = {'hips': turned(m[0])}
        upper(pose, m[1], 0, m[2], m[3], 0.5, m[7:16].reshape(3, 3), m[16:25].reshape(3, 3))
        for s, side in SIDE.items():
            pose['thigh' + side] = turned(-m[4] * (1 + 0.15 * s), s * 0.15, s * 0.10)
            pose['shin' + side] = turned(m[5] * (1 - 0.10 * s))
            pose['foot' + side] = turned(m[6])
        world = place(pose, (0, 0, 0))
        low, ankle = 9, 0
        for bone, (a, b, r) in SPANS.items():
            turn, at = world[bone]
            for q in (a, b): low = min(low, (at + turn.apply(V(*q) - AT[bone]))[1] - r)
        ankle = (world['footL'][1][2] + world['footR'][1][2]) / 2
        if feet is None: feet = 0
        root.append((0, -low, feet - ankle))
        for n in NAMES: keys[n].append(pose[n].as_quat())
    return name, np.linspace(0, seconds, frames + 1), steady(keys), {'hips': np.array(root)}


def falls():
    out_l, out_r = ((0.25, 0.3, 0.9), (0, 0.5, 0.85), (0, 0, 1)), ((-0.35, 0.1, 0.9), (0, 0.5, 0.85), (0, -0.3, 0.95))
    wide_l, wide_r = ((0.95, 0.25, 0.05), (0.8, 0.6, 0.0), (0.7, 0.7, 0)), ((-0.9, -0.4, 0.05), (-0.95, 0.2, 0.0), (-1, 0, 0))
    back = [(0.00, 0.10, 0.55, -0.40, 0.30, 0.25, 0.35, 0, out_l, out_r),
            (0.22, -0.15, -0.20, -0.70, 0.20, 0.45, 0.80, 0.1, ((0.5, 0.5, 0.7), (0.3, 0.8, 0.5), (0, 1, 0.2)), ((-0.6, 0.4, 0.7), (-0.3, 0.8, 0.5), (0, 1, 0.2))),
            (0.62, -0.85, 0.30, -0.10, 0.20, 1.00, 1.30, 0.2, ((0.8, 0.5, 0.3), (0.6, 0.8, 0.2), (0.3, 1, 0)), ((-0.8, 0.3, 0.3), (-0.6, 0.8, 0.2), (-0.3, 1, 0))),
            (1.00, -1.55, -0.05, -0.05, 0.55, 0.10, 0.20, 0.6, wide_l, wide_r)]
    flat_l, flat_r = ((0.45, 0.88, 0.10), (0.15, 0.98, 0.05), (0, 1, 0)), ((-0.85, 0.50, 0.05), (-0.3, 0.95, 0.05), (0.2, 1, 0))
    front = [(0.00, 0.10, 0.55, -0.40, 0.30, 0.25, 0.35, 0, out_l, out_r),
             (0.42, 0.05, 0.75, 0.25, 0.25, 0.20, 1.62, 1.0, ((0.3, -0.7, 0.5), (0.1, -0.7, 0.7), (0, -0.9, 0.3)), ((-0.3, -0.8, 0.4), (-0.1, -0.8, 0.6), (0, -0.9, 0.3))),
             (0.58, 0.20, 0.80, 0.35, 0.30, 0.18, 1.72, 1.0, ((0.3, -0.5, 0.7), (0.1, -0.4, 0.9), (0, -0.5, 0.8)), ((-0.3, -0.6, 0.6), (-0.1, -0.5, 0.8), (0, -0.6, 0.7))),
             (1.00, 1.50, 0.10, -0.10, 0.60, 0.00, 0.12, 1.1, flat_l, flat_r)]
    return [fall('fallBack', 1.15, back), fall('fallFront', 1.55, front)]


# ---- Putting it together ----

ARMS = {1: ['chest', 'armL', 'foreL', 'handL'], -1: ['chest', 'armR', 'foreR', 'handR']}
LEGS = {1: ['hips', 'thighL', 'shinL', 'footL'], -1: ['hips', 'thighR', 'shinR', 'footR']}
# Shape, low corner, high corner, step, triangles near and far, paint, bones
PIECES = [
    (head, (-0.11, 1.44, -0.15), (0.11, 1.84, 0.13), 0.0062, 3200, 420, paint_head, ['chest', 'head']),
    (jaw, (-0.09, 1.54, -0.03), (0.09, 1.68, 0.11), 0.0055, 420, 90, paint_jaw, ['jaw']),
    (shirt, (-0.40, 0.79, -0.16), (0.40, 1.53, 0.16), 0.0095, 2700, 540, paint_shirt, ['hips', 'spine', 'chest', 'armL', 'armR', 'thighL', 'thighR']),
    (trousers, (-0.20, 0.10, -0.15), (0.20, 1.16, 0.15), 0.0100, 1700, 360, paint_trousers, ['hips', 'thighL', 'shinL', 'thighR', 'shinR']),
    (partial(arm, 1), (0.10, 0.66, -0.09), (0.66, 1.50, 0.11), 0.0065, 1700, 260, paint_skin, ARMS[1]),
    (partial(arm, -1), (-0.40, 1.12, -0.08), (-0.10, 1.50, 0.08), 0.0080, 300, 60, paint_stump, ARMS[-1]),
    (bare_arm, (-0.66, 0.66, -0.06), (-0.22, 1.32, 0.11), 0.0055, 1700, 240, paint_bone, ARMS[-1]),
    (partial(foot, 1), (0.03, -0.01, -0.10), (0.19, 0.56, 0.22), 0.0070, 650, 120, paint_skin, LEGS[1]),
    (partial(foot, -1), (-0.19, -0.01, -0.10), (-0.03, 0.56, 0.22), 0.0070, 650, 120, paint_skin, LEGS[-1]),
]


def openness(p, n):
    out = np.ones(len(p))
    for h, w in ((0.010, 0.18), (0.028, 0.22), (0.070, 0.25), (0.130, 0.15)): out -= w * np.clip(1 - whole(p + n * h) / h, 0, 1)
    return np.clip(out, 0.20, 1)


def piece(job):
    shape, lo, hi, step, near, far, paint, bones = job
    v, f = surface(shape, V(*lo), V(*hi), step)
    out = []
    for count in (near, far):
        v, f = simplify(v, f, count, 1 + 4.0 * (v[:, 2] > 0.02) * (shape is head))
        n = normals(v, shape, 0.0015)
        c, kind = paint(v, n)
        out.append((v, n, np.c_[c * openness(v, n)[:, None], kind], f, *weights(v, bones)))
    return out


def hard(_):
    def dress(v, n, f, color, kind, bone):
        j, w = np.zeros((len(v), 4), 'u1'), np.zeros((len(v), 4))
        j[:, 0], w[:, 0] = NAMES.index(bone), 1
        tone = (0.75 + 0.5 * noise(v, 0.012))[:, None] if kind != EYE else 1
        return v, n, np.c_[np.tile(V(*color), (len(v), 1)) * tone, np.full(len(v), kind)], f, j, w
    near = [dress(*m) for m in small_parts()]
    far = [m for m, raw in zip(near, small_parts()) if raw[4] == EYE or raw[5] in ('chest', 'spine')]
    near.append(dress(*strands(420), (0.035, 0.032, 0.022), HAIR, 'head'))
    return near, far


def shell_shape(bone, p):
    if bone == 'head': return np.minimum(ellipsoid(p, (0, 1.718, -0.018), (0.084, 0.100, 0.108)), limb(p, (0, 1.680, 0.030), (0, 1.585, 0.045), 0.066, 0.046))
    if bone == 'chest': return np.maximum(ribcage(p) - 0.014, 1.20 - p[..., 1])
    if bone == 'spine': return np.maximum(join(belly(p), ribcage(p), 0.05) - 0.014, np.abs(p[..., 1] - 1.12) - 0.10)
    if bone == 'hips': return np.maximum(pelvis(p) - 0.014, 0.88 - p[..., 1])
    a, b, r = SPANS[bone]
    r0, r1 = {'arm': (0.055, 0.046), 'fore': (0.040, 0.027), 'hand': (0.030, 0.036), 'thigh': (0.088, 0.066), 'shin': (0.060, 0.045), 'foot': (0.038, 0.030)}[bone[:-1]]
    if bone == 'foreR': r0, r1 = 0.030, 0.024
    if bone[:-1] == 'hand': b = V(*b) + (V(*b) - V(*a)) * 0.35
    if bone[:-1] == 'foot': a, b = V(*a) + V(0, -0.035, -0.02), V(*b) + V(0, 0.015, 0.04)
    return limb(p, a, b, r0, r1)


def grown(bone, p):
    return shell_shape(bone, p) - 0.015  # A finger wider than the drawn part, to be kind


def shell(bone):
    a, b, _ = SPANS[bone]
    lo, hi = np.minimum(a, b) - 0.24, np.maximum(a, b) + 0.24
    return bone, *simplify(*surface(partial(grown, bone), lo, hi, 0.018), 130 if bone == 'head' else 110 if bone in ('chest', 'spine', 'hips') else 44, np.ones(99999))


def main():
    with ProcessPoolExecutor(4) as pool:
        pieces, small = pool.map(piece, PIECES), pool.submit(hard, 0)
        hit = list(pool.map(shell, [n for n in NAMES if n != 'jaw']))
        pieces, small = list(pieces), small.result()
    skinned = []
    for k, name in enumerate(('near', 'far')):
        parts, faces, base = [p[k] for p in pieces] + small[k], [], 0
        for p in parts:
            faces.append(p[3] + base)
            base += len(p[0])
        col = lambda i: np.concatenate([p[i] for p in parts])
        skinned.append((name, col(0), col(1), col(2), np.concatenate(faces), col(4), col(5)))
    write(OUT, BONES, skinned, hit, [walk(), run(), *falls()])
    print('wrote', OUT.name, OUT.stat().st_size // 1024, 'KB; near', len(skinned[0][4]), 'far', len(skinned[1][4]), 'hit', sum(len(h[2]) for h in hit), 'triangles in', len(hit), 'shells')


if __name__ == '__main__':
    main()
