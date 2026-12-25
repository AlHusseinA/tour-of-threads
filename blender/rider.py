"""The cyclist and the road bike. Metres, facing +z, wheels standing on y = 0.

The body is one skin, modelled as a blend of solids in the pose it has with both cranks level, and tied to eight
bones that the app moves: 0 bicycle, 1 torso, then thigh, shin and foot for each side. Nodes hip_*, knee_* and
ankle_* record where those bones stood when the skin was made.
"""
import math

import bpy
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from common import *

R = dict(hipY=0.965, hipZ=-0.215, hipX=0.095, bbY=0.285, bbZ=-0.05, crank=0.172, foot=0.115, thigh=0.455, shin=0.445, rear=-0.49, front=0.53)
WHEEL = 0.34
BIND = 2.45                                                     # crank angle of the modelling pose
SIZE = 2048

BODY, HELMET, GLASS, FRAME, CARBON, TYRE, RIM, METAL, SPOKE, RING, CHAIN, BOTTLE, SHOE, TAPE, RUBBER, LAMP, STRAP, SADDLE, GLOWRIM, DISC = range(1, 21)


def leg(at):
    """Hip, knee and ankle with their turns, for a crank angle. The same sums as pedal() in scene3d.js."""
    toe = 0.16 * math.sin(at + 0.5) + 0.12
    py, pz = R['bbY'] + math.cos(at) * R['crank'], R['bbZ'] + math.sin(at) * R['crank']
    ay, az = py + 0.105 + math.sin(toe) * R['foot'], pz - math.cos(toe) * R['foot'] + 0.01
    hy, hz = R['hipY'], R['hipZ']
    d = min(R['thigh'] + R['shin'] - 0.004, math.hypot(ay - hy, az - hz))
    up = math.atan2(az - hz, hy - ay) + math.acos((R['thigh'] ** 2 + d * d - R['shin'] ** 2) / (2 * R['thigh'] * d))
    ky, kz = hy - math.cos(up) * R['thigh'], hz + math.sin(up) * R['thigh']
    return [((hy, hz), -up), ((ky, kz), -math.atan2(az - kz, ky - ay)), ((ay, az), toe - 0.06)]


BONES = [(arr(0, y, z), rotation('x', a)) for (y, z), a in leg(BIND)]


def at_bone(i, side, *p):
    """A point given in a leg bone's own frame (x towards the outside of the body)."""
    o, m = BONES[i]
    q = o + m @ arr(*p)
    return arr(side * (R['hipX'] + q[0]), q[1], q[2])


def to_bone(i, p):
    o, m = BONES[i]
    q = p.copy()
    q[..., 0] = np.abs(q[..., 0]) - R['hipX']
    return (q - o) @ m


# ---------- the body ----------

SHOULDER, WRIST = arr(0.176, 1.262, 0.168), arr(0.206, 0.992, 0.436)
_d = WRIST - SHOULDER
_l = np.linalg.norm(_d)
_u = _d / _l
_a = (0.288 ** 2 + _l ** 2 - 0.252 ** 2) / (2 * _l)
_p = arr(0.62, -0.42, -0.36)
_p = _p - _u * (_p @ _u)
ELBOW = SHOULDER + _u * _a + _p / np.linalg.norm(_p) * math.sqrt(0.288 ** 2 - _a ** 2)
SPINE = [(0.912, -0.262, 0.118, 0.088), (0.952, -0.256, 0.143, 0.100), (1.000, -0.222, 0.149, 0.108), (1.055, -0.150, 0.136, 0.102), (1.115, -0.062, 0.141, 0.108),
         (1.172, 0.026, 0.154, 0.116), (1.222, 0.100, 0.163, 0.112), (1.258, 0.158, 0.150, 0.092), (1.290, 0.205, 0.092, 0.068)]


def mirrored(shape, add):
    for s in (1, -1):
        add(lambda x, y, z, s=s: (s * x, y, z), s)
    return shape


def torso():
    t = Shape().spine(SPINE, power=2.25)
    for s in (1, -1):
        t.ball((s * 0.076, 0.948, -0.285), (0.074, 0.082, 0.070), 0.05)                      # glutes
        t.ball((s * 0.165, 1.262, 0.150), (0.066, 0.064, 0.074), 0.05)                       # shoulders
        t.ball((s * 0.088, 1.262, 0.062), (0.070, 0.050, 0.095), 0.04, turn=rotation('x', -0.72))   # shoulder blades
        t.ball((s * 0.118, 1.165, 0.040), (0.050, 0.060, 0.120), 0.05, turn=rotation('x', -0.72))   # lats
        t.ball((s * 0.070, 1.185, 0.150), (0.075, 0.050, 0.070), 0.05)                       # chest
    t.cone((0, 1.285, 0.190), (0, 1.375, 0.300), 0.060, 0.056, 0.04)                         # neck
    for s in (1, -1):
        t.cone((s * 0.085, 1.285, 0.150), (s * 0.03, 1.345, 0.245), 0.036, 0.030, 0.05)       # trapezius
    return t


def head():
    h = Shape()
    h.ball((0, 1.446, 0.330), (0.074, 0.086, 0.096), 0.02)
    h.ball((0, 1.392, 0.366), (0.056, 0.066, 0.062), 0.05)                                   # face
    h.cone((0, 1.352, 0.392), (0, 1.345, 0.400), 0.026, 0.021, 0.035)                        # chin
    for s in (1, -1):
        h.cone((s * 0.052, 1.390, 0.322), (s * 0.018, 1.348, 0.390), 0.018, 0.017, 0.035)     # jaw
        h.ball((s * 0.038, 1.405, 0.410), (0.020, 0.016, 0.014), 0.02)                       # cheeks
        h.ball((s * 0.030, 1.428, 0.428), (0.017, 0.011, 0.012), 0.012, cut=True)            # eye sockets
        h.ball((s * 0.074, 1.402, 0.322), (0.009, 0.030, 0.018), 0.008, turn=rotation('x', -0.25))   # ears
        h.ball((s * 0.078, 1.404, 0.326), (0.006, 0.018, 0.009), 0.005, cut=True)
    h.cone((0, 1.432, 0.422), (0, 1.400, 0.446), 0.007, 0.0115, 0.012)                       # nose
    h.ball((0, 1.396, 0.436), (0.016, 0.008, 0.011), 0.01)
    h.ball((0, 1.374, 0.423), (0.021, 0.0055, 0.009), 0.006)                                 # lips
    h.ball((0, 1.366, 0.420), (0.018, 0.0055, 0.009), 0.006)
    h.cone((0, 1.375, 0.300), (0, 1.41, 0.335), 0.056, 0.055, 0.03)
    return h


def arms():
    a = Shape()
    for s in (1, -1):
        m = arr(s, 1, 1)
        S, E, W = SHOULDER * m, ELBOW * m, WRIST * m
        a.cone(S, E, 0.056, 0.040, 0.03)
        a.ball(lerp(S, E, 0.18), (0.056, 0.060, 0.058), 0.04)                               # deltoid
        a.cone(lerp(S, E, 0.30) + arr(0, 0.012, 0.014), lerp(S, E, 0.68) + arr(0, 0.008, 0.012), 0.040, 0.036, 0.03)   # biceps
        a.cone(lerp(S, E, 0.30) - arr(0, 0.010, 0.014), lerp(S, E, 0.72) - arr(0, 0.006, 0.010), 0.040, 0.033, 0.03)   # triceps
        a.ball(E, 0.037, 0.02)
        a.cone(E, W, 0.038, 0.0255, 0.025)
        a.ball(lerp(E, W, 0.27) + arr(s * 0.007, 0.004, 0), (0.041, 0.040, 0.046), 0.035)     # forearm
        # Hands, resting on the hoods with the fingers curled round them.
        a.cone(W, W + arr(-s * 0.001, -0.008, 0.030), 0.0245, 0.026, 0.02, flat=1.1)
        a.ball((s * 0.208, 0.976, 0.480), (0.036, 0.018, 0.044), 0.018, turn=rotation('x', -0.12))
        for i in range(4):
            z, n = 0.475 + i * 0.0185, 1 - abs(i - 1.2) * 0.07
            a.cone((s * 0.233, 0.972, z), (s * 0.2425, 0.944, z + 0.010), 0.0105 * n, 0.0095 * n, 0.006)
            a.cone((s * 0.2425, 0.944, z + 0.010), (s * 0.226, 0.921, z + 0.010), 0.0095 * n, 0.0088 * n, 0.005)
        a.cone((s * 0.190, 0.972, 0.462), (s * 0.176, 0.957, 0.492), 0.0125, 0.0105, 0.012)   # thumb
        a.cone((s * 0.176, 0.957, 0.492), (s * 0.180, 0.940, 0.512), 0.0105, 0.0090, 0.006)
    return a


class Pair:
    """Two shapes that touch without flowing into each other, as thigh and calf do behind the knee."""

    def __init__(self, a, b, blend):
        self.a, self.b, self.blend, self.items = a, b, blend, a.items + b.items

    def bounds(self):
        return Shape.bounds(self)

    def __call__(self, p, far=0.2):
        a, b, k = self.a(p, far), self.b(p, far), self.blend
        w = np.clip(0.5 + 0.5 * (b - a) / k, 0, 1)
        return b * (1 - w) + a * w - k * w * (1 - w)


def legs():
    a, low = Shape(), Shape()
    for s in (1, -1):
        B = lambda i, *p: at_bone(i, s, *p)
        turn = [m for _, m in BONES]
        a.cone(B(0, 0, 0.0, 0), B(0, -0.004, -0.24, 0.004), 0.087, 0.071, 0.03)
        a.cone(B(0, -0.004, -0.24, 0.004), B(0, 0, -0.455, 0), 0.069, 0.046, 0.04)
        a.ball(B(0, 0.012, -0.185, 0.024), (0.068, 0.170, 0.062), 0.05, turn=turn[0])          # front of the thigh
        a.ball(B(0, -0.028, -0.375, 0.020), (0.030, 0.058, 0.032), 0.035, turn=turn[0])        # the teardrop above the knee
        a.ball(B(0, 0.028, -0.345, 0.018), (0.026, 0.070, 0.030), 0.035, turn=turn[0])
        a.ball(B(0, 0, -0.22, -0.030), (0.056, 0.160, 0.052), 0.05, turn=turn[0])              # hamstrings
        low.ball(B(1, 0, 0.004, 0.024), (0.036, 0.046, 0.030), 0.03, turn=turn[1])               # kneecap
        low.cone(B(1, 0, 0, 0), B(1, 0, -0.20, -0.004), 0.046, 0.039, 0.03)
        low.cone(B(1, 0, -0.20, -0.004), B(1, 0, -0.415, 0), 0.037, 0.0275, 0.03)
        low.ball(B(1, -0.015, -0.128, -0.026), (0.036, 0.094, 0.040), 0.035, turn=turn[1])       # calf, inner head lower
        low.ball(B(1, 0.018, -0.112, -0.024), (0.034, 0.086, 0.038), 0.035, turn=turn[1])
        low.ball(B(1, 0.024, -0.432, 0.0), (0.012, 0.015, 0.013), 0.014, turn=turn[1])           # ankle bones
        low.ball(B(1, -0.024, -0.424, 0.004), (0.012, 0.015, 0.013), 0.014, turn=turn[1])
        low.cone(B(2, 0, 0.012, -0.002), B(2, 0, -0.040, -0.012), 0.030, 0.032, 0.02)
    return Pair(a, low, 0.016)


def shoes():
    a = Shape()
    for s in (1, -1):
        B = lambda *p: at_bone(2, s, *p)
        m = BONES[2][1]
        a.cone(B(0, -0.048, -0.050), B(0, -0.056, 0.040), 0.0345, 0.0355, 0.02)
        a.cone(B(0, -0.056, 0.040), B(-0.002, -0.069, 0.112), 0.0355, 0.0290, 0.025, flat=1.25)
        a.cone(B(-0.002, -0.069, 0.112), B(-0.004, -0.074, 0.152), 0.0270, 0.0200, 0.02, flat=1.45)
        a.cone(B(0, -0.010, -0.018), B(0, -0.050, -0.022), 0.0355, 0.037, 0.02)
        a.cone(B(0, -0.024, 0.012), B(0, -0.050, 0.075), 0.026, 0.022, 0.03)
        a.ball(B(0, 0.034, -0.006), (0.034, 0.026, 0.040), 0.006, cut=True, turn=m)           # opening
    base = a.__call__

    class Flat(Shape):                                          # a flat, stiff sole
        def __call__(self, p, far=0.2):
            q = to_bone(2, np.asarray(p, dtype=float).copy())
            under = -0.0865 + 0.010 * smooth(-0.02, 0.03, q[..., 2]) * (1 - smooth(0.06, 0.12, q[..., 2])) - q[..., 1]
            d, k = base(p, far), 0.006
            h = np.clip(0.5 - 0.5 * (d - under) / k, 0, 1)
            return lerp(d, under, h) + k * h * (1 - h)
    f = Flat()
    f.items = a.items
    return f


class Union:
    """Torso, head and arms blend into each other; the legs blend with the torso but not with one another."""

    def __init__(self):
        self.torso, self.head, self.arms, self.legs = torso(), head(), arms(), legs()

    def parts(self, p):
        return [f(p) for f in (self.torso, self.head, self.arms, self.legs)]

    def __call__(self, p, far=0.2):
        t, h, a, l = self.parts(p)

        def join(a, b, k):
            w = np.clip(0.5 + 0.5 * (b - a) / k, 0, 1)
            return b * (1 - w) + a * w - k * w * (1 - w)
        return join(join(join(t, a, 0.045), l, 0.05), h, 0.022)


def helmet():
    c, m = arr(0, 1.452, 0.318), rotation('x', 0.20)
    H = lambda x, y, z: c + m @ arr(x, y, z)
    h = Shape()
    h.ball(H(0, 0, 0), (0.092, 0.094, 0.138), 0.01, turn=m)
    h.ball(H(0, 0.012, -0.060), (0.082, 0.078, 0.104), 0.03, turn=m)
    # Long vents along the top, short ones at the sides and the back.
    for x, z0, z1, r in ((0.0, 0.116, -0.02, 0.0115), (0.030, 0.112, -0.03, 0.0120), (0.058, 0.088, -0.03, 0.0110)):
        for s in ((1, -1) if x else (1,)):
            top = lambda z: math.sqrt(max(0.02, 1 - (x / 0.092) ** 2 - (z / 0.138) ** 2)) * 0.094
            pts = [H(s * x * (1 - 0.12 * k), top(z) + 0.002, z) for k, z in enumerate(np.linspace(z0, z1, 4))]
            for p, q in zip(pts, pts[1:]):
                h.cone(p, q, r, r, 0.004, cut=True)
    for x, z0, z1 in ((0.018, -0.062, -0.118), (0.050, -0.052, -0.098)):
        for s in (1, -1):
            y = lambda z: math.sqrt(max(0.02, 1 - (x / 0.082) ** 2 - ((z + 0.060) / 0.104) ** 2)) * 0.078 + 0.012
            h.cone(H(s * x, y(z0) + 0.002, z0), H(s * x * 0.8, y(z1) + 0.002, z1), 0.0105, 0.0085, 0.004, cut=True)
    h.ball(H(0, -0.012, 0.004), (0.080, 0.090, 0.112), 0.004, cut=True, turn=m)              # room for the head
    base = h.__call__

    class Cut(Shape):                                           # the lower edge: up at the front, down behind the ears
        def __call__(self, p, far=0.2):
            q = (np.asarray(p, dtype=float) - c) @ m
            z = q[..., 2]
            edge = -0.012 + 0.030 * smooth(0.02, 0.13, z) - 0.020 * smooth(0.02, -0.09, z) + 0.014 * np.exp(-((z + 0.005) / 0.03) ** 2)
            return np.maximum(base(p, far), (edge - q[..., 1]) * 0.9)
    f = Cut()
    f.items = h.items
    return f


# ---------- the bicycle ----------

BB, SEAT, HEAD_TOP, HEAD_LOW = (0, 0.285, -0.05), (0, 0.772, -0.194), (0, 0.818, 0.327), (0, 0.668, 0.377)


def frame():
    f = Shape()
    f.cone(BB, (0, 0.700, 0.362), 0.036, 0.034, 0.02, flat=0.68)                              # down tube
    f.cone(BB, SEAT, 0.026, 0.024, 0.02, flat=0.62)
    f.cone((0, 0.752, -0.188), (0, 0.798, 0.330), 0.019, 0.023, 0.02, flat=0.82)               # top tube
    f.cone(HEAD_LOW, HEAD_TOP, 0.0265, 0.0225, 0.02, flat=0.86)
    f.cone((-0.036, 0.285, -0.05), (0.036, 0.285, -0.05), 0.029, 0.029, 0.018)                 # bottom bracket
    for s in (1, -1):
        f.cone((s * 0.026, 0.281, -0.082), (s * 0.049, 0.300, -0.250), 0.0150, 0.0125, 0.02)
        f.cone((s * 0.049, 0.300, -0.250), (s * 0.063, 0.336, -0.482), 0.0125, 0.0095, 0.015)
        f.cone((s * 0.012, 0.640, -0.160), (s * 0.046, 0.560, -0.262), 0.0100, 0.0085, 0.02)   # low-set seat stays
        f.cone((s * 0.046, 0.560, -0.262), (s * 0.062, 0.348, -0.484), 0.0085, 0.0075, 0.01)
        f.ball((s * 0.063, 0.341, -0.488), (0.0055, 0.017, 0.017), 0.012)
    return f


def fork():
    f = Shape()
    f.cone((0, 0.655, 0.381), (0, 0.628, 0.392), 0.029, 0.026, 0.02, flat=0.95)
    for s in (1, -1):
        f.cone((s * 0.018, 0.640, 0.387), (s * 0.044, 0.585, 0.408), 0.022, 0.021, 0.025, flat=0.6)
        f.cone((s * 0.044, 0.585, 0.408), (s * 0.052, 0.420, 0.470), 0.021, 0.015, 0.02, flat=0.55)
        f.cone((s * 0.052, 0.420, 0.470), (s * 0.055, 0.342, 0.528), 0.015, 0.010, 0.02, flat=0.62)
        f.ball((s * 0.0555, 0.340, 0.530), (0.0055, 0.014, 0.014), 0.01)
    return f


def bars():
    out = []
    for s in (1, -1):
        path = [(0, 0.920, 0.402), (s * 0.10, 0.920, 0.404), (s * 0.170, 0.920, 0.410), (s * 0.196, 0.918, 0.436), (s * 0.205, 0.914, 0.470), (s * 0.208, 0.896, 0.504),
                (s * 0.210, 0.858, 0.518), (s * 0.212, 0.815, 0.500), (s * 0.213, 0.790, 0.455), (s * 0.213, 0.786, 0.395)]
        c = curve(path, 27)
        out.append(Part(**vars_of(sweep(c[:10], [(0.0155, 0.012), (0.0135, 0.0135)], 10, up=(0, 1, 0))), cls=CARBON))
        out.append(Part(**vars_of(sweep(c[9:], 0.0165, 10)), cls=TAPE))
        out.append(Part(**vars_of(sweep([(s * 0.205, 0.916, 0.462), (s * 0.205, 0.925, 0.485), (s * 0.206, 0.931, 0.515), (s * 0.207, 0.946, 0.543), (s * 0.207, 0.966, 0.556)],
                                        [(0.013, 0.012), (0.0175, 0.019), (0.0175, 0.020), (0.0165, 0.020), (0.012, 0.013)], 12, 10, power=2.4)), cls=RUBBER))
        out.append(Part(**vars_of(sweep([(s * 0.208, 0.938, 0.560), (s * 0.211, 0.905, 0.574), (s * 0.217, 0.862, 0.566), (s * 0.224, 0.822, 0.548), (s * 0.227, 0.806, 0.546)],
                                        [(0.010, 0.006), (0.0085, 0.004), (0.0085, 0.0035), (0.0095, 0.0035), (0.004, 0.003)], 6, 10)), cls=CARBON))
    out.append(Part(**vars_of(sweep([(0, 0.862, 0.313), (0, 0.878, 0.335), (0, 0.916, 0.398)], [(0.020, 0.020), (0.018, 0.0185), (0.020, 0.018)], 14, 10, power=2.6)), cls=CARBON))
    out.append(lathe([(0.0005, 0.0), (0.021, 0.0), (0.021, 0.050), (0.0005, 0.050)], 20, 'y', cls=CARBON).turn('x', -0.32).move(0, 0.818, 0.327))
    out.append(box(0.046, 0.010, 0.074, 0, 0.945, 0.432, bevel=0.004, cls=GLASS).turn('x', -0.18, (0, 0.945, 0.432)))      # bike computer
    return out


def vars_of(p):
    return dict(verts=p.v, faces=p.f, uvw=p.uvw)


def saddle():
    rows = [(-0.336, 0.950, 0.002, 0.004), (-0.332, 0.950, 0.044, 0.014), (-0.314, 0.952, 0.069, 0.021), (-0.285, 0.955, 0.066, 0.022), (-0.250, 0.955, 0.044, 0.021), (-0.200, 0.955, 0.027, 0.019),
            (-0.150, 0.955, 0.021, 0.017), (-0.112, 0.952, 0.017, 0.015), (-0.098, 0.950, 0.010, 0.010), (-0.094, 0.949, 0.002, 0.003)]
    c = curve([(z, y, w) for z, y, w, _ in rows], 26)
    t = np.interp(np.linspace(0, 1, 26), np.linspace(0, 1, len(rows)), [r[3] for r in rows])
    rings = []
    for (z, y, w), d in zip(c, t):
        a = np.arange(20) / 20 * TAU
        x, up = np.cos(a) * w, np.sin(a)
        dip = -0.006 * np.exp(-(x / 0.011) ** 2) * (up > 0) * smooth(-0.33, -0.30, z) * smooth(-0.11, -0.14, z)      # pressure-relief channel
        rings.append(np.stack([x, y + np.where(up > 0, up * d * 0.75, up * d * 1.05) - (x / 0.07) ** 2 * 0.010 + dip, np.full(20, z)], 1))
    out = [grid(rings, cap=(True, True), cls=SADDLE)]
    for s in (1, -1):
        out.append(sweep([(s * 0.012, 0.940, -0.125), (s * 0.021, 0.922, -0.175), (s * 0.022, 0.920, -0.270), (s * 0.032, 0.940, -0.305)], 0.0035, 6, 14, cls=METAL))
    out.append(sweep([(0, 0.775, -0.196), (0, 0.914, -0.236)], [(0.0135, 0.020), (0.0135, 0.018)], 14, 4, up=(1, 0, 0), cls=CARBON).copy())
    out.append(box(0.052, 0.018, 0.034, 0, 0.918, -0.237, bevel=0.005, cls=METAL))
    out.append(box(0.024, 0.044, 0.014, 0, 0.868, -0.252, bevel=0.004, cls=LAMP))
    return out


def chainset():
    """Everything that turns with the cranks, about the origin. The right crank points straight up."""
    c, out = R['crank'], []
    for r, x, teeth in ((0.098, 0.050, 42), (0.072, 0.041, 30)):
        a = np.arange(teeth * 2) / (teeth * 2) * TAU
        rr = r + np.where(np.arange(teeth * 2) % 2, 0.0028, -0.0022)
        ring = lambda q, d: np.stack([np.full(len(a), x + d), np.cos(a) * q, np.sin(a) * q], 1)
        out.append(grid([ring(r - 0.016, -0.0016), ring(rr, -0.0010), ring(rr, 0.0010), ring(r - 0.016, 0.0016), ring(r - 0.016, -0.0016)], cls=RING))
    for i in range(4):                                          # spider
        a = (i + 0.5) / 4 * TAU
        d = arr(0, math.cos(a), math.sin(a))
        out.append(sweep([arr(0.054, 0, 0), arr(0.050, 0, 0) + d * 0.045, arr(0.0485, 0, 0) + d * 0.086], [(0.006, 0.019), (0.005, 0.012), (0.0035, 0.009)], 8, 6, up=(1, 0, 0), cls=CARBON))
    out.append(lathe([(0.0005, -0.068), (0.013, -0.068), (0.013, 0.068), (0.0005, 0.068)], 16, 'x', cls=METAL))
    for s in (1, -1):
        out.append(sweep([(s * 0.060, -s * 0.012, 0), (s * 0.066, s * 0.02, 0), (s * 0.071, s * c * 0.6, 0), (s * 0.073, s * (c - 0.004), 0), (s * 0.073, s * (c + 0.012), 0)],
                         [(0.0085, 0.017), (0.0085, 0.0175), (0.0070, 0.0130), (0.0065, 0.0125), (0.0045, 0.0070)], 10, 9, up=(1, 0, 0), power=2.7, cls=CARBON))
    return out


def pedals():
    """The pedal bodies stay flat under the shoes, so they ride with the feet."""
    out = []
    for s in (1, -1):
        p = [box(0.056, 0.014, 0.060, 0.004, -0.099, 0.112, bevel=0.005, cls=CARBON), box(0.044, 0.010, 0.050, 0.0, -0.0885, 0.110, bevel=0.003, cls=RUBBER)]
        for q in p:
            o, m = BONES[2]
            v = o + q.v @ m.T
            v[:, 0] = s * (v[:, 0] + R['hipX'])
            q.v = v
            if s < 0:
                q.f = [f[::-1] for f in q.f]
            q.bone = 4 if s > 0 else 7
            out.append(q)
    return out


def wheel(rear):
    out = []
    a = np.linspace(0, TAU, 9)
    out.append(lathe([(WHEEL - 0.0135 + math.cos(t) * 0.0135, math.sin(t) * 0.0135) for t in a], 60, 'x', cls=TYRE))
    out.append(lathe([(WHEEL - 0.020, 0.0110), (WHEEL - 0.030, 0.0135), (WHEEL - 0.052, 0.0125), (WHEEL - 0.070, 0.0060), (WHEEL - 0.074, 0.0), (WHEEL - 0.070, -0.0060), (WHEEL - 0.052, -0.0125),
                      (WHEEL - 0.030, -0.0135), (WHEEL - 0.020, -0.0110)], 60, 'x', cls=RIM))
    for s in (1, -1):
        out.append(light(s))
    n = 20
    for i in range(n):
        s, t = (1 if i % 2 else -1), i / n * TAU
        lean = 0.34 * (1 if (i // 2) % 2 else -1)
        hub = arr(s * 0.026, math.cos(t + lean) * 0.021, math.sin(t + lean) * 0.021)
        rim = arr(s * 0.002, math.cos(t) * (WHEEL - 0.070), math.sin(t) * (WHEEL - 0.070))
        out.append(sweep([hub, rim], [(0.0017, 0.0007)] * 2, 4, 2, up=(1, 0, 0), cap=False, cls=SPOKE))
    out.append(lathe([(0.009, -0.050), (0.011, -0.040), (0.0235, -0.028), (0.0235, -0.024), (0.0125, -0.018), (0.0125, 0.018), (0.0235, 0.024), (0.0235, 0.028), (0.011, 0.040), (0.009, 0.050)], 18, 'x', cls=METAL))
    out.append(lathe([(0.050, -0.036), (0.070, -0.036), (0.070, -0.038), (0.050, -0.038), (0.050, -0.036)], 32, 'x', cls=DISC))
    for i in range(5):
        t = i / 5 * TAU
        out.append(sweep([(-0.037, math.cos(t) * 0.02, math.sin(t) * 0.02), (-0.037, math.cos(t + 0.5) * 0.052, math.sin(t + 0.5) * 0.052)], [(0.001, 0.005)] * 2, 4, 2, up=(1, 0, 0), cls=METAL))
    if rear:
        for k, r in enumerate((0.052, 0.046, 0.040, 0.034, 0.029, 0.025)):
            x = 0.0270 + k * 0.0042
            out.append(lathe([(0.016, x - 0.0012), (r, x - 0.0008), (r, x + 0.0008), (0.016, x + 0.0012)], 18, 'x', cls=METAL))
    return out


def light(s):
    p = lathe([(WHEEL - 0.0265, 0.0144), (WHEEL - 0.0335, 0.0146)], 60, 'x', cls=GLOWRIM)
    return p if s > 0 else p.scale(-1, 1, 1)


def drivetrain():
    """Chain, derailleur, and a bottle in its cage: the parts that stay with the frame."""
    x, a0, r0, r1 = 0.0455, R['bbZ'], 0.099, 0.036
    rear, out = arr(0, WHEEL, R['rear']), []
    front = arr(0, R['bbY'], a0)
    loop = [front + arr(0, math.sin(t), math.cos(t)) * r0 for t in np.linspace(math.pi * 0.62, -math.pi * 0.56, 22)]
    jockey, low = arr(0, 0.285, -0.478), arr(0, 0.232, -0.452)
    loop += [low + arr(0, math.sin(t), math.cos(t)) * 0.016 for t in np.linspace(-0.4, -math.pi * 0.95, 6)]
    loop += [jockey + arr(0, math.sin(t), math.cos(t)) * 0.016 for t in np.linspace(-0.7, 0.9, 5)]
    loop += [rear + arr(0, math.sin(t), math.cos(t)) * r1 for t in np.linspace(-math.pi * 0.45, -math.pi * 1.42, 10)]
    loop = np.array(loop) + arr(x, 0, 0)
    out.append(sweep(np.vstack([loop, loop[:1]]), (0.0030, 0.0042), 4, up=(1, 0, 0), cap=False, cls=CHAIN, angle=20))
    for c in (jockey, low):
        out.append(lathe([(0.0005, x - 0.002), (0.0145, x - 0.002), (0.0145, x + 0.002), (0.0005, x + 0.002)], 14, 'x', cls=CARBON).move(*c))
    out.append(sweep([jockey + arr(x + 0.005, 0.012, 0), low + arr(x + 0.005, -0.012, 0)], [(0.0015, 0.011), (0.0015, 0.010)], 6, 3, up=(1, 0, 0), cls=CARBON))
    out.append(sweep([rear + arr(0.060, -0.005, 0), arr(0.062, 0.312, -0.500), arr(0.056, 0.288, -0.480)], [(0.006, 0.010), (0.009, 0.013), (0.007, 0.010)], 8, 6, up=(1, 0, 0), cls=CARBON))
    d = arr(0, 0.700 - 0.285, 0.362 + 0.05)
    d /= np.linalg.norm(d)
    n = arr(0, d[2], -d[1])
    foot = arr(*BB) + d * 0.150 + n * 0.066
    tilt = math.atan2(d[2], d[1])
    flask = lathe([(0.0005, 0), (0.033, 0.001), (0.0365, 0.006), (0.0365, 0.070), (0.0335, 0.078), (0.0335, 0.092), (0.0365, 0.100), (0.0365, 0.140), (0.030, 0.153), (0.0250, 0.156), (0.0250, 0.168), (0.012, 0.172),
                   (0.0105, 0.184), (0.0005, 0.186)], 20, 'y', cls=BOTTLE)
    out.append(flask.turn('x', tilt).move(*foot))
    for s in (1, -1):
        out.append(sweep([foot + d * 0.012 - n * 0.040, foot + d * 0.03 + arr(s * 0.036, 0, 0) - n * 0.012, foot + d * 0.075 + arr(s * 0.038, 0, 0) + n * 0.010, foot + d * 0.088 + arr(s * 0.018, 0, 0) + n * 0.034],
                         0.0032, 6, 12, cls=CARBON))
    for s in (1,):                                              # disc calipers
        out.append(box(0.022, 0.052, 0.026, -0.046, 0.408, -0.448, bevel=0.005, cls=CARBON).turn('x', 0.7, (-0.046, 0.408, -0.448)))
        out.append(box(0.022, 0.052, 0.026, -0.052, 0.398, 0.452, bevel=0.005, cls=CARBON).turn('x', 0.4, (-0.052, 0.398, 0.452)))
    return out


def glasses():
    c = arr(0, 1.424, 0.342)
    a, b = np.linspace(-1.18, 1.18, 25), np.linspace(-1, 1, 7)
    out = []
    rings = []
    for v in b:
        drop = v * 0.0225 - 0.0035 * (1 - v) * 0.5
        w = np.cos(a)
        lift = np.where(v < 0, 0.007 * np.exp(-(a / 0.16) ** 2), 0) - np.where(v < 0, -1, 1) * 0.007 * np.abs(a / 1.18) ** 3      # nose notch, tapering wings
        rings.append(np.stack([np.sin(a) * 0.0815, c[1] + drop + lift + 0.004, c[2] + w * 0.1005 - 0.006 * v * v], 1))
    front = grid(rings, closed=False, cls=GLASS)
    out.append(front)
    out.append(sweep([p + arr(0, 0.001, 0) for p in rings[-1]], (0.0017, 0.0022), 5, cls=CARBON))
    for s in (1, -1):
        out.append(sweep([rings[3][0 if s < 0 else -1], (s * 0.080, 1.432, 0.350), (s * 0.079, 1.426, 0.318)], (0.0013, 0.0028), 5, 8, cls=CARBON))
        for z in (0.352, 0.312):                                # helmet straps, meeting under the ear
            out.append(sweep([(s * 0.079, 1.452, z), (s * 0.0745, 1.41, (z + 0.342) / 2), (s * 0.063, 1.368, 0.348)], (0.0012, 0.0060), 4, 8, up=(1, 0, 0), cls=STRAP))
        out.append(sweep([(s * 0.063, 1.368, 0.348), (s * 0.040, 1.334, 0.366), (0, 1.322, 0.380)], (0.0050, 0.0012), 4, 8, up=(0, 1, 0), cls=STRAP))
    return out


# ---------- putting it together ----------

def rig(p, bone=None):
    """Two bones and the weight of the second, for each point of the skin."""
    n = len(p)
    out = np.zeros((n, 4))
    if bone is not None:
        out[:, :2] = bone
        return out
    side = np.where(p[:, 0] >= 0, 0, 3)
    t, s, f = (to_bone(i, p) for i in range(3))
    body = Union()
    limb = np.argmin(np.stack(body.parts(p)), 0)
    legs_, arms_ = limb == 3, limb == 2
    # Torso to thigh, across the hip.
    hip = smooth(0.050, -0.125, t[:, 1] + 0.10 * np.clip(-t[:, 2], -0.05, 0.08))
    out[:, 0], out[:, 1], out[:, 2] = 1, 2 + side, hip * np.where(legs_, 1, 0.55 * smooth(0.03, 0.0, np.abs(p[:, 0]) * 0 + 0.0) * 0 + smooth(0.02, -0.02, body.legs(p) - 0.012) * 0.8)
    out[legs_, 2] = hip[legs_]
    # Across the knee, on the plane that halves its angle.
    o1, m0, m1 = BONES[1][0], BONES[0][1], BONES[1][1]
    along = m0 @ arr(0, -1, 0) + m1 @ arr(0, -1, 0)
    along /= np.linalg.norm(along)
    q = p.copy()
    q[:, 0] = np.abs(q[:, 0]) - R['hipX']
    knee = (q - o1) @ along
    low = legs_ & (knee > -0.055)
    out[low, 0], out[low, 1] = (2 + side)[low], (3 + side)[low]
    out[low, 2] = smooth(-0.055, 0.055, knee[low])
    foot = legs_ & (s[:, 1] < -0.36)
    out[foot, 0], out[foot, 1] = (3 + side)[foot], (4 + side)[foot]
    out[foot, 2] = smooth(-0.395, -0.450, s[foot, 1])
    # The hands stay on the bars while the shoulders rock.
    S, E = SHOULDER, ELBOW
    q = np.abs(p[:, 0:1]) * arr(1, 0, 0) + p * arr(0, 1, 1)
    u = np.clip((q - S) @ (E - S) / ((E - S) @ (E - S)), 0, 1)
    v = np.clip((q - E) @ (WRIST - E) / ((WRIST - E) @ (WRIST - E)), 0, 1)
    out[arms_, 0], out[arms_, 1] = 1, 0
    out[arms_, 2] = (0.45 * smooth(0.1, 1, u) + 0.55 * smooth(0, 0.9, v))[arms_]
    return out


def sdf_part(shape, step, triangles, cls, relax=1, bounds=None, **kw):
    low, high = bounds or shape.bounds()
    v, f = solidify(shape, low, high, step)
    v, f = simplify(v, f, triangles, relax)
    for _ in range(2):                                          # settle back on the true surface
        g = gradient(shape, v)
        v = v - g * np.clip(shape(v), -0.004, 0.004)[:, None]
    return Part(v, f, cls=cls, normals=gradient(shape, v), **kw)


def model():
    body = Union()
    boxes = [s.bounds() for s in (body.torso, body.head, body.arms, body.legs)]
    log('rider: body')
    skin_ = sdf_part(body, 0.0042, 8400, BODY, bounds=(np.min([b[0] for b in boxes], 0), np.max([b[1] for b in boxes], 0)))
    skin_.shape = body
    log('rider: shoes, helmet, frame')
    shoe = sdf_part(shoes(), 0.0030, 1200, SHOE)
    lid = sdf_part(helmet(), 0.0024, 1700, HELMET, relax=1)
    fr = sdf_part(frame(), 0.0030, 2200, FRAME)
    fk = sdf_part(fork(), 0.0026, 800, FRAME)
    skin_.rig = rig(skin_.v)
    shoe.rig = rig(shoe.v, 0)
    shoe.rig[:, 0] = shoe.rig[:, 1] = np.where(shoe.v[:, 0] >= 0, 4, 7)
    lid.rig = rig(lid.v, 1)
    parts = [skin_, shoe, lid, fr, fk]
    for p in glasses():
        p.rig = rig(p.v, 1)
        parts.append(p)
    parts += bars() + saddle() + drivetrain()
    for p in pedals():
        p.rig = rig(p.v, p.bone)
        parts.append(p)
    for p in parts:
        p.node = 'rider'
        if not hasattr(p, 'rig'):
            p.rig = rig(p.v, 0)
    for p in chainset():
        p.node, p.rig = 'crank', rig(p.v, 0)
        parts.append(p.turn('x', BIND).move(*BB))
    for name, z in (('wheel_rear', R['rear']), ('wheel_front', R['front'])):
        for p in wheel(name == 'wheel_rear'):
            p.node, p.rig = name, rig(p.v, 0)
            parts.append(p.move(0, WHEEL, z))
    for p in parts:
        glow = {GLOWRIM: 1, LAMP: 2}.get(p.cls, 0)
        p.rig[:, 3] = glow
    return parts


# ---------- painting ----------

def lettering(text, box_, height, font='DejaVuSans-Bold.ttf'):
    """A greyscale picture of some text, to be laid on a surface."""
    import glob
    paths = glob.glob(f'/usr/share/fonts/**/{font}', recursive=True) + glob.glob(os.path.join(os.path.dirname(bpy.__file__), '**', 'Inter*.woff2'), recursive=True)
    img = Image.new('L', box_, 0)
    f = ImageFont.truetype(paths[0], height) if paths else ImageFont.load_default(height)
    ImageDraw.Draw(img).text((box_[0] / 2, box_[1] / 2), text, fill=255, font=f, anchor='mm')
    return np.asarray(img, dtype=np.float32) / 255


def lay(img, u, v):
    """Look up a picture at u (left to right) and v (top to bottom), both 0..1; nothing outside."""
    from scipy import ndimage
    inside = (u > 0) & (u < 1) & (v > 0) & (v < 1)
    out = np.zeros(len(u), dtype=np.float32)
    out[inside] = ndimage.map_coordinates(img, [v[inside] * (img.shape[0] - 1), u[inside] * (img.shape[1] - 1)], order=1)
    return out


def ribbon(x, a, b, soft=0.0006):
    return smooth(a - soft, a + soft, x) * (1 - smooth(b - soft, b + soft, x))


NUMBER = lettering('11', (256, 256), 210)
WORD = lettering('THREADS', (768, 128), 118)
SPINE_P = np.array([(y, z) for y, z, _, _ in SPINE])


def body_marks(p):
    """Where a point of the skin lies on the clothes."""
    body = Union()
    limb = np.argmin(np.stack(body.parts(p)), 0)
    t, s = to_bone(0, p), to_bone(1, p)
    S, E, W = SHOULDER, ELBOW, WRIST
    q = p.copy()
    q[:, 0] = np.abs(q[:, 0])
    arm = (q - S) @ (E - S) / ((E - S) @ (E - S))
    fore = (q - E) @ (W - E) / np.linalg.norm(W - E)
    d = arr(0, 1.172 - 1.0, 0.026 + 0.222)
    d /= np.linalg.norm(d)
    n = arr(0, d[2], -d[1])                                     # out through the back
    rel = p - arr(0, 1.0, -0.222)
    neck = arr(0, 0.090, 0.110) / np.linalg.norm(arr(0, 0.090, 0.110))
    return dict(limb=limb, t=t, s=s, arm=arm, fore=fore, along=rel @ d, out=rel @ n, neck=(p - arr(0, 1.285, 0.190)) @ neck, round=np.linalg.norm(np.cross(p - arr(0, 1.285, 0.190), neck), axis=1), ax=np.abs(p[:, 0]))


def body_relief(p, k):
    """Cloth folds, seams, pockets, tendons: height in metres over the smooth body."""
    limb, a, o, ax = k['limb'], k['along'], k['out'], k['ax']
    jersey = ((limb == 0) & (a > -0.03) & (k['neck'] < 0.028)) | ((limb == 2) & (k['arm'] < 0.70))
    h = np.zeros(len(p))
    # Folds: stretched noise, strongest under the belly, at the waist, behind the shoulders and in the elbow crease.
    f1 = fbm(np.stack([p[:, 0] * 9, a * 38 + p[:, 0] * 10, o * 8], 1), 3, 3)
    f2 = fbm(np.stack([p[:, 0] * 16, a * 70 - p[:, 0] * 22, o * 14], 1), 3, 9)
    where = np.where(limb == 0, 0.35 + 0.9 * smooth(0.02, -0.06, o) + 0.5 * smooth(0.10, 0.02, a) + 0.5 * smooth(0.10, 0.15, ax), 0.55)
    crease = lambda f: 1 - np.abs(2 * f - 1) ** 0.8
    h += jersey * where * (0.0042 * crease(f1) + 0.0018 * crease(f2))
    g = fbm(np.stack([p[:, 0] * 18, k['arm'] * 11, (p[:, 1] - p[:, 2]) * 16], 1), 3, 21)
    h += ((limb == 2) & (k['arm'] < 0.70)) * 0.0022 * crease(g)
    # Pockets across the lower back.
    pocket = (limb == 0) * smooth(0.02, 0.04, o)
    h += pocket * 0.0028 * ribbon(a, 0.012, 0.150, 0.004) * (ax < 0.125)
    h -= pocket * 0.0022 * (np.exp(-((a - 0.150) / 0.0016) ** 2) + np.exp(-((ax - 0.042) / 0.0012) ** 2) * ribbon(a, 0.0, 0.150) + np.exp(-((ax - 0.125) / 0.0014) ** 2) * ribbon(a, 0.0, 0.150))
    # Hems and seams.
    h += (limb == 0) * 0.0012 * ribbon(a, -0.030, -0.012) + (limb == 0) * 0.0016 * smooth(-0.031, -0.029, a) * ((k['neck'] < 0.028) | (k['round'] > 0.076))
    h += (limb == 2) * (0.0016 * (k['arm'] < 0.70) + 0.0008 * ribbon(k['arm'], 0.62, 0.70, 0.004))
    h += (limb < 2) * (k['round'] < 0.076) * (0.0022 * ribbon(k['neck'], 0.004, 0.028))
    zip_ = (limb == 0) & (o < -0.04)
    h += zip_ * (0.0012 * np.exp(-(ax / 0.004) ** 2) * (0.6 + 0.4 * np.sign(np.sin(a * 2600))))
    h -= (limb == 0) * 0.0012 * np.exp(-((ax - 0.118 - 0.02 * smooth(0.1, 0.3, a)) / 0.0012) ** 2) * (a > -0.03)
    ty = -k['t'][:, 1]
    shorts = (limb == 3) & (ty < 0.262) | ((limb == 0) & (a <= -0.03))
    h += (limb == 3) * (0.0014 * (ty < 0.262) + 0.0009 * ribbon(ty, 0.232, 0.262))
    f3 = fbm(np.stack([p[:, 0] * 14, ty * 40, k['t'][:, 2] * 12], 1), 3, 33)
    h += shorts * 0.0014 * crease(f3) * smooth(0.14, 0.02, ty)
    # Socks, tendons and veins.
    sy = -k['s'][:, 1]
    h += (limb == 3) * (0.0014 * (sy > 0.262) + 0.0009 * ribbon(sy, 0.262, 0.276) + (sy > 0.276) * 0.0004 * np.sin(np.arctan2(k['s'][:, 0], k['s'][:, 2]) * 60))
    bare = ((limb == 3) & (ty > 0.262) & (sy < 0.262)) | ((limb == 2) & (k['arm'] > 0.70) & (k['fore'] < 0.215))
    v = fbm(p * arr(30, 22, 22), 3, 51)
    h += bare * 0.0004 * np.exp(-((v - 0.5) / 0.02) ** 2) * 0.8
    glove = (limb == 2) & (k['fore'] > 0.232)
    h += glove * 0.0012 + (limb == 2) * 0.0010 * ribbon(k['fore'], 0.232, 0.246)
    # The race number, pinned on.
    u, w = number_uv(p, k)
    h += ((u > 0) & (u < 1) & (w > 0) & (w < 1) & (o > 0.03) & (limb == 0)) * (0.0009 + 0.0010 * fbm(p * 30, 2, 5))
    return h


def number_uv(p, k):
    return 0.5 - p[:, 0] / 0.150, (0.302 - k['along']) / 0.128


def paint_body(p, k, ao):
    n = len(p)
    limb, a, o, ax = k['limb'], k['along'], k['out'], k['ax']
    ty, sy = -k['t'][:, 1], -k['s'][:, 1]
    col, rough, tint = np.zeros((n, 3)), np.full(n, 0.62), np.zeros(n)
    mottle = fbm(p * 24, 4, 7)[:, None]
    skin_ = linear('#bd8560') * (0.86 + 0.28 * mottle)
    warm = np.exp(-(np.minimum(np.abs(ty - 0.455), 1) / 0.06) ** 2) * (limb == 3) + np.exp(-((k['arm'] - 1) / 0.16) ** 2) * (limb == 2) + (limb == 1) * np.exp(-((p[:, 1] - 1.40) / 0.03) ** 2) * 0.6
    skin_ = skin_ * (1 - warm[:, None] * arr(0.02, 0.16, 0.20))
    col[:] = skin_
    head_ = limb == 1
    stubble = head_ * smooth(1.392, 1.372, p[:, 1]) * smooth(0.30, 0.34, p[:, 2]) * (0.55 + 0.45 * noise(p * 900, 3))
    col = col * (1 - 0.42 * stubble[:, None] * arr(1, 0.95, 0.9))
    lips = head_ * np.exp(-((p[:, 1] - 1.370) / 0.0055) ** 2) * (ax < 0.020) * (p[:, 2] > 0.415)
    col = lerp(col, linear('#8c4a3e') * np.ones((n, 1)), 0.7 * lips[:, None])
    hair = head_ * np.maximum(smooth(1.415, 1.425, p[:, 1]) * smooth(0.325, 0.300, p[:, 2]), smooth(1.462, 1.468, p[:, 1]))
    col = lerp(col, linear('#1c1512') * np.ones((n, 1)), hair[:, None])
    rough[:] = 0.50
    navy, white, ink = linear('#171b45'), linear('#eeeef4'), linear('#0c0d22')

    def put(mask, colour, r, t=0.0):
        m = np.clip(mask, 0, 1)
        col[:] = lerp(col, np.ones((n, 1)) * colour, m[:, None])
        rough[:] = lerp(rough, r, m)
        tint[:] = lerp(tint, t, m)

    collar_top = smooth(0.027, 0.029, k['neck']) * (k['round'] < 0.076)
    knit = 0.94 + 0.06 * noise(p * 700, 11)
    shorts = np.where(limb == 3, 1 - smooth(0.2612, 0.2628, ty), 0) * 1.0 + ((limb == 0) & (a <= -0.02))
    put(shorts, navy * 0.75, 0.55)
    put(np.where(limb == 3, ribbon(ty, 0.232, 0.262), 0), arr(0.95, 0.95, 0.95), 0.6, 1)
    put(np.where((limb == 3) & (ty < 0.232), ribbon(k['t'][:, 0] * 0 + np.abs(k['t'][:, 2]), -1, 0.016) * (k['t'][:, 0] > 0), 0), arr(0.9, 0.9, 0.9), 0.6, 1)
    jersey = np.where(limb == 0, smooth(-0.0305, -0.0295, a) * (1 - collar_top), 0) + np.where(limb == 2, 1 - smooth(0.697, 0.703, k['arm']), 0)
    put(jersey, arr(0.97, 0.97, 0.97), 0.70, 1)
    side = np.where(limb == 0, smooth(0.117, 0.119, ax - 0.02 * smooth(0.1, 0.3, a)) * (1 - smooth(0.030, 0.032, np.abs(o))), 0) * jersey
    put(side, navy, 0.75)
    put(np.where(limb == 0, ribbon(a, -0.030, -0.012), 0), navy, 0.6)
    put(np.where(limb == 2, ribbon(k['arm'], 0.625, 0.703, 0.002), 0), navy, 0.65)
    put(np.where(limb == 2, ribbon(k['arm'], 0.585, 0.612, 0.002), 0), white, 0.65)
    put(np.where(limb < 2, ribbon(k['neck'], 0.004, 0.028) * (k['round'] < 0.076), 0), navy, 0.65)
    put(np.where((limb == 0) & (o < -0.04), np.exp(-(ax / 0.0035) ** 2), 0), ink, 0.4)
    put(np.where((limb == 0) & (o > 0.02), (np.exp(-((a - 0.150) / 0.0022) ** 2) + np.exp(-((ax - 0.042) / 0.0013) ** 2) * ribbon(a, 0, 0.150)) * 0.7 * (ax < 0.125), 0), ink, 0.7)
    word = np.where((limb == 0) & (o > 0.03), lay(WORD, 0.5 - p[:, 0] / 0.225, (0.392 - a) / 0.040), 0)
    put(word, ink, 0.6)
    u, w = number_uv(p, k)
    on = (limb == 0) & (o > 0.03)
    plate = np.where(on, ribbon(u, 0.0, 1.0, 0.006) * ribbon(w, 0.0, 1.0, 0.008), 0)
    put(plate, white, 0.45)
    put(plate * ribbon(w, 0.03, 0.17, 0.008) * ribbon(u, 0.04, 0.96, 0.006), arr(0.95, 0.95, 0.95), 0.45, 1)
    put(plate * lay(NUMBER, (u - 0.12) / 0.76, (w - 0.20) / 0.76), ink, 0.45)
    pins = sum(np.exp(-(((u - x) * 0.15) ** 2 + ((w - y) * 0.128) ** 2) / 0.0024 ** 2) for x in (0.07, 0.93) for y in (0.10, 0.92))
    put(np.where(on, np.clip(pins * 1.6, 0, 1), 0), arr(0.6, 0.6, 0.65), 0.25)
    sock = np.where(limb == 3, smooth(0.2612, 0.2628, sy), 0)
    put(sock, white, 0.8)
    put(sock * (ribbon(sy, 0.283, 0.291) + ribbon(sy, 0.297, 0.300)), arr(0.95, 0.95, 0.95), 0.8, 1)
    glove = np.where(limb == 2, smooth(0.2315, 0.2325, k['fore']), 0)
    put(glove, navy * 1.1, 0.6)
    put(glove * ribbon(k['fore'], 0.232, 0.246), arr(0.95, 0.95, 0.95), 0.6, 1)
    put(glove * (p[:, 1] > 0.984) * ribbon(p[:, 2], 0.470, 0.476, 0.001) * 0.8, white, 0.6)
    col[tint > 0.5] *= knit[tint > 0.5][:, None]
    return col, rough, tint


def paint(maps):
    p, cls = maps['position'], np.round(maps['cls'] ).astype(int)
    n = len(p)
    ao = maps['ao']
    col, rough, tint = np.full((n, 3), 0.5), np.full(n, 0.5), np.zeros(n)
    wanted = maps['bevel'].copy()
    white, ink, navy = linear('#eceaf6'), linear('#0b0a1c'), linear('#171b45')

    def relief(mask, fn, e=0.0007):
        """Tilt the normals by the slope of a height function."""
        q, N, T = p[mask], wanted[mask], maps['tan'][mask]
        T = T - N * (T * N).sum(1, keepdims=True)
        T /= np.linalg.norm(T, axis=1, keepdims=True)
        B = np.cross(N, T)
        h = fn(q)
        m = N - T * ((fn(q + T * e) - h) / e)[:, None] - B * ((fn(q + B * e) - h) / e)[:, None]
        wanted[mask] = m / np.linalg.norm(m, axis=1, keepdims=True)

    m = cls == BODY
    log(f'rider: painting {m.sum()} texels of body')
    shape = Union()
    wanted[m] = gradient(shape, p[m])
    k = body_marks(p[m])
    relief(m, lambda q: body_relief(q, body_marks(q)))
    col[m], rough[m], tint[m] = paint_body(p[m], k, ao[m])

    def flat(c, colour, r, t=0.0):
        s = cls == c
        col[s], rough[s], tint[s] = colour, r, t
        return s

    # Helmet: glossy shell, dark inside the vents, one stripe in the rider's colour.
    s = cls == HELMET
    c, turn = arr(0, 1.452, 0.318), rotation('x', 0.20)
    q = (p[s] - c) @ turn
    shell = np.minimum(np.sqrt(((q / arr(0.092, 0.094, 0.138)) ** 2).sum(1)), 9)
    back = np.sqrt((((q - arr(0, 0.012, -0.060)) / arr(0.082, 0.078, 0.104)) ** 2).sum(1))
    deep = smooth(0.975, 0.945, np.maximum(shell, np.where(q[:, 2] < -0.02, 2 - np.clip(back, 0.9, 1.1) * 0 - 1 - (1 - back), shell)))
    outer = lerp(white * np.ones((len(q), 1)), linear('#12122b') * np.ones((len(q), 1)), deep[:, None])
    band = ribbon(np.abs(q[:, 0]), 0.0135, 0.0185) * (1 - deep)
    rim = smooth(0.012, 0.004, q[:, 1] - (-0.012 + 0.030 * smooth(0.02, 0.13, q[:, 2]) - 0.020 * smooth(0.02, -0.09, q[:, 2])))
    outer = lerp(outer, linear('#12122b') * np.ones((len(q), 1)), (rim * 0.95)[:, None])
    word = lay(WORD, 0.5 + np.sign(q[:, 0]) * -(q[:, 2] + 0.030) / 0.085, (0.034 - q[:, 1]) / 0.0145) * (np.abs(q[:, 0]) > 0.05)
    outer = lerp(outer, ink * np.ones((len(q), 1)), word[:, None])
    col[s] = lerp(outer, np.full((len(q), 3), 0.95), band[:, None])
    tint[s] = band
    rough[s] = lerp(0.16, 0.8, deep)

    s = flat(GLASS, linear('#0a1c33'), 0.04)
    s = cls == FRAME
    q = p[s]
    pearl = white * (0.97 + 0.03 * fbm(q * 60, 2, 2)[:, None])
    ends = smooth(0.625, 0.640, q[:, 1]) * smooth(0.300, 0.330, q[:, 2])                      # head tube and crown in the rider's colour
    stays = smooth(-0.330, -0.336, q[:, 2]) + smooth(0.440, 0.436, q[:, 1]) * (q[:, 2] > 0.4)
    flash = np.clip(ends + stays, 0, 1)
    d = arr(0, 0.415, 0.412) / np.linalg.norm(arr(0, 0.415, 0.412))
    along, up = (q - arr(*BB)) @ d, (q - arr(*BB)) @ arr(0, d[2], -d[1])
    text = lay(WORD, np.where(q[:, 0] > 0, 1 - (along - 0.13) / 0.30, (along - 0.13) / 0.30), 0.5 - up / 0.050) * (np.abs(q[:, 0]) > 0.008)
    lines = np.exp(-((along - 0.45) / 0.0015) ** 2) + np.exp(-((along - 0.462) / 0.0008) ** 2)
    col[s] = lerp(lerp(pearl, np.full((len(q), 3), 0.95), flash[:, None]), ink * np.ones((len(q), 1)), np.clip(text + lines * (q[:, 2] < 0.31), 0, 1)[:, None])
    tint[s] = flash * (1 - np.clip(text, 0, 1))
    rough[s] = 0.20
    s = cls == CARBON
    q = p[s]
    weave = 0.75 + 0.5 * ((np.floor(q[:, 0] * 420 + q[:, 1] * 420) + np.floor(q[:, 2] * 420 - q[:, 1] * 420)) % 2)
    col[s], rough[s] = linear('#15152a') * weave[:, None], 0.30
    s = cls == TYRE
    q = p[s]
    c0 = np.where((np.abs(q[:, 2] - R['rear']) < 0.4)[:, None], arr(0, WHEEL, R['rear']), arr(0, WHEEL, R['front']))
    e = q - c0
    r, ang = np.hypot(e[:, 1], e[:, 2]), np.arctan2(e[:, 1], e[:, 2])
    wall = smooth(WHEEL - 0.0075, WHEEL - 0.0085, r)
    col[s] = lerp(linear('#17161d') * np.ones((len(q), 1)), linear('#8a5a34') * np.ones((len(q), 1)), wall[:, None])
    rough[s] = 0.85
    relief(s, lambda q: 0.0007 * (np.sin(np.arctan2(q[:, 1] - WHEEL, q[:, 2] - np.where(np.abs(q[:, 2] - R['rear']) < 0.4, R['rear'], R['front'])) * 210 + np.abs(q[:, 0]) * 700) > 0.2) * (np.abs(q[:, 0]) > 0.004))
    s = cls == RIM
    q = p[s]
    e = q - np.where((np.abs(q[:, 2] - R['rear']) < 0.4)[:, None], arr(0, WHEEL, R['rear']), arr(0, WHEEL, R['front']))
    ang, r = np.arctan2(e[:, 1], e[:, 2]) / TAU * 3 % 1, np.hypot(e[:, 1], e[:, 2])
    u = np.where(q[:, 0] > 0, (ang - 0.3) / 0.36, 1 - (ang - 0.3) / 0.36)
    word = lay(WORD, u, ((WHEEL - 0.037) - r) / 0.0225)
    col[s], rough[s] = lerp(linear('#14142a') * np.ones((len(q), 1)), white * np.ones((len(q), 1)), word[:, None]), 0.28
    flat(METAL, linear('#aab0c8'), 0.25)
    flat(DISC, linear('#9aa0b4'), 0.35)
    flat(SPOKE, linear('#8f96b8'), 0.3)
    flat(RING, linear('#b9bdd0'), 0.28)
    s = flat(CHAIN, linear('#8d90a0'), 0.35)
    q = p[s]
    col[s] *= (0.35 + 0.65 * (np.sin((q[:, 2] + q[:, 1] * 0.3) * 500) > -0.3))[:, None]
    s = flat(BOTTLE, arr(0.95, 0.95, 0.95), 0.4, 1)
    s = cls == SHOE
    q = to_bone(2, p[s])
    sole = smooth(-0.0745, -0.0765, q[:, 1] - 0.012 * smooth(0.05, 0.14, q[:, 2]) * 0)
    col[s], rough[s] = white, 0.34
    heel = smooth(-0.052, -0.055, q[:, 2]) * (1 - sole)
    col[s] = lerp(col[s], np.full((len(q), 3), 0.95), heel[:, None])
    tint[s] = heel
    dials = sum(np.exp(-(((q[:, 1] + y) / 0.0085) ** 2 + ((q[:, 2] - z) / 0.0085) ** 2) ** 3) for y, z in ((0.034, 0.030), (0.047, 0.072))) * (q[:, 0] > 0.005)
    holes = (np.sin(q[:, 2] * 700) * np.sin((q[:, 0] + q[:, 1]) * 700) > 0.55) * ribbon(q[:, 2], 0.095, 0.150) * (1 - sole)
    dark = np.clip(sole + dials + holes * 0.8, 0, 1)
    col[s] = lerp(col[s], linear('#14142c') * np.ones((len(q), 1)), dark[:, None])
    relief(s, lambda q_: 0.0016 * sum(np.exp(-(((to_bone(2, q_)[:, 1] + y) / 0.0085) ** 2 + ((to_bone(2, q_)[:, 2] - z) / 0.0085) ** 2) ** 3) for y, z in ((0.034, 0.030), (0.047, 0.072))) * (to_bone(2, q_)[:, 0] > 0.005))
    s = flat(TAPE, linear('#1a1a30'), 0.75)
    relief(s, lambda q: 0.0010 * ((q[:, 1] * 38 + q[:, 2] * 38 + np.sin(q[:, 0] * 60)) % 1))
    flat(RUBBER, linear('#111122'), 0.7)
    s = flat(LAMP, linear('#ff2f4f'), 0.4)
    flat(STRAP, linear('#12122b'), 0.7)
    s = flat(SADDLE, linear('#13132a'), 0.5)
    q = p[s]
    col[s] = lerp(col[s], white * np.ones((len(q), 1)), (ribbon(np.abs(q[:, 0]), 0.0, 0.004) * smooth(-0.300, -0.305, q[:, 2]) * 0)[:, None])
    flat(GLOWRIM, arr(1, 1, 1), 0.4)
    # Dust and shade settle where the light does not reach.
    col *= (0.80 + 0.20 * smooth(0.1, 0.7, ao))[:, None]
    return col, rough, tint, tangent_normals(maps, wanted)


def build():
    fresh()
    parts = model()
    whole, names = assemble(parts)
    count = {}
    for p in parts:
        count[p.cls] = count.get(p.cls, 0) + sum(len(f) - 2 for f in p.f)
    log('rider:', sum(count.values()), 'triangles', count)
    rigs = np.vstack([p.rig for p in parts])
    unwrap(whole, margin=0.002, weight={BODY: 2.0, HELMET: 1.8, SHOE: 1.7, FRAME: 1.4, TYRE: 0.55, RIM: 0.8, GLASS: 0.6, SPOKE: 0.5, CHAIN: 0.8, METAL: 0.8, GLOWRIM: 0.3})
    maps = bake_maps(whole, SIZE, samples=64, bevel=0.0012, reach=0.35)
    col, rough, tint, bump = paint(maps)
    mask = maps['mask']
    textures = dict(
        colour=save_jpeg(fill(mask, col, 0.5), 'rider-colour', 84, srgb=True),
        relief=save_jpeg(fill(mask, bump, (0, 0, 1)) * 0.5 + 0.5, 'rider-relief', 80),
        surface=save_jpeg(np.stack([fill(mask, maps['ao'][:, None], 1, 1.0)[..., 0], fill(mask, rough[:, None], 0.5)[..., 0], fill(mask, tint[:, None], 0)[..., 0]], -1), 'rider-surface', 84, size=1024))
    mat = material('Rider', textures=textures)
    split(whole, names, mat, {'crank': arr(*BB), 'wheel_rear': arr(0, WHEEL, R['rear']), 'wheel_front': arr(0, WHEEL, R['front'])}, rigs)
    for side, x in (('r', 1), ('l', -1)):
        for name, (o, m) in zip(('hip', 'knee', 'ankle'), BONES):
            e = bpy.data.objects.new(f'{name}_{side}', None)
            e.location = to_blender(arr(x * R['hipX'], o[1], o[2]))
            e.rotation_euler = (math.atan2(m[2][1], m[1][1]), 0, 0)
            bpy.context.scene.collection.objects.link(e)
    for o in bpy.data.objects:
        if o.name == 'crank':
            o['crank_angle'] = BIND
    export(os.path.join(ASSETS, 'rider.glb'))


def split(whole, names, mat, origins, extra=None, extra_name='_RIG'):
    """Cut the joined object into the nodes the app moves, each about its own origin."""
    mesh = whole.data
    n = len(mesh.vertices)
    v = np.empty(n * 3)
    mesh.vertices.foreach_get('co', v)
    v = from_blender(v.reshape(-1, 3))
    faces = np.empty(len(mesh.loops), dtype=np.int32)
    mesh.loops.foreach_get('vertex_index', faces)
    faces = faces.reshape(-1, 3)
    uv = np.empty(len(mesh.loops) * 2)
    mesh.uv_layers['uv'].data.foreach_get('uv', uv)
    uv = uv.reshape(-1, 3, 2)
    normal = np.empty(len(mesh.loops) * 3)
    mesh.corner_normals.foreach_get('vector', normal)
    normal = normal.reshape(-1, 3, 3)
    node = np.empty(len(mesh.polygons), dtype=np.int32)
    mesh.attributes['node'].data.foreach_get('value', node)
    made = []
    for i, name in enumerate(names):
        pick = node == i
        used, inverse = np.unique(faces[pick], return_inverse=True)
        at = np.asarray(origins.get(name, (0, 0, 0)), dtype=float)
        o = new_object(name, v[used] - at, inverse.reshape(-1, 3))
        o.location = to_blender(at)
        m = o.data
        layer = m.uv_layers.new(name='uv')
        layer.data.foreach_set('uv', uv[pick].ravel())
        m.polygons.foreach_set('use_smooth', [True] * len(m.polygons))
        m.normals_split_custom_set(normal[pick].reshape(-1, 3).tolist())
        if extra is not None:
            a = m.attributes.new(extra_name, 'FLOAT_COLOR', 'POINT')
            a.data.foreach_set('color', extra[used].ravel())
        m.materials.append(mat)
        made.append(o)
    bpy.data.objects.remove(whole)
    return made


if __name__ == '__main__':
    build()
