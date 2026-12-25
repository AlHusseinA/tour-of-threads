"""The two ships. App space: the bay opens along +z, y = 0 is the hangar deck, z = 0 is where the rider waits.

The outlines come from the shapes the app already draws, so that camera, collisions and docking need no change; what is
new is the surface: rounded edges, real panels and frames, and baked relief, shade and wear.
"""
import sys

import bpy
import numpy as np

from common import *
from rider import lay, lettering, ribbon, split

SIZE = 2048
BAY = dict(x=2.7, top=4.3, deep=11.4, lip=-1.0)
# Surface classes shared by both ships.
SHELL, KEEL, DARK, BAYWALL, DECK, GLASS, FRAME, RIM, NOZZLE, TILE, RIB, FIN, POD, TIP, GREEBLE, WINDOWBED = range(1, 17)

# Lights are plain meshes with a material the app recognises by name.
LIGHTS = dict(Lamp_yellow='#ffd23f', Lamp_cyan='#4cc9f0', Lamp_warm='#ffe3b4', Lamp_window='#ffcf8c', Lamp_ice='#a8e2ff', Lamp_green='#5dffa6', Lamp_red='#ff5a70',
              Chequer_light='#f4f1ff', Chequer_dark='#0d0c24', Seam='#ff8a35', Ring_violet='#8f7bff', Ring_cyan='#7fd8ff', Ring_ice='#a9c8ff', Engine='#ffb070')


class Ship:
    def __init__(self, name):
        self.name, self.parts, self.lights = name, [], []

    def add(self, *parts):
        self.parts += parts

    def light(self, material_name, *parts, node='lights'):
        for p in parts:
            self.lights.append((node, material_name, p))


# ---------- arrival ship ----------

HULL = np.array([(-27, 0.10, 2.25, 1.95, 2, 0), (-26, 0.75, 2.75, 1.35, 2, 0), (-23.5, 1.75, 3.5, 0.55, 2.1, 0), (-20, 2.75, 4.25, -0.3, 2.2, 0), (-16, 3.6, 4.95, -1.05, 2.4, 0),
                 (-12, 4.1, 5.4, -1.5, 2.6, 0.3), (-8, 4.25, 5.6, -1.6, 2.8, 0.8), (-4.5, 4.0, 5.45, -1.35, 3, 1.4), (BAY['lip'] - 0.7, 3.45, 5.05, -0.85, 3.3, 2.0), (BAY['lip'], 3.12, 4.78, -0.62, 3.5, 2.2)])


def section(row, a, grow=1.0):
    z, w, top, low, square, lean = row
    c, k, h, p = np.cos(a), np.sin(a), (top - low) / 2, 2 / square
    y = np.sign(k) * np.abs(k) ** p
    return np.stack([np.sign(c) * np.abs(c) ** p * w * grow, (top + low) / 2 + y * h * grow, z + lean * (y * 0.5 + 0.1)], -1)


def hull_at(z):
    from scipy.interpolate import PchipInterpolator
    if not hasattr(hull_at, 'f'):
        hull_at.f = PchipInterpolator(HULL[:, 0], HULL[:, 1:])
    return (z, *hull_at.f(np.clip(z, -27, BAY['lip'])))


def bay_at(z, grow=1.0):
    return (z, BAY['x'] * grow, (BAY['top'] + 0.3) * grow - 0.3, -0.34, 6, 2.2 * smooth(-6, BAY['lip'], z))


def around(n, a0=0, a1=TAU, closed=True):
    return np.linspace(a0, a1, n + 1)[:-1] if closed else np.linspace(a0, a1, n)


def on_hull(z, a, lift=0.0):
    """A point on the hull and the way out from it."""
    p = section(hull_at(z), np.asarray(a))
    q, r = section(hull_at(z), np.asarray(a) + 1e-3), section(hull_at(z + 0.01), np.asarray(a))
    n = np.cross(q - p, r - p)
    n = n / np.linalg.norm(n, axis=-1, keepdims=True)
    return p + n * lift, n


def arrival():
    s = Ship('arrival-ship')
    A = around(88)
    zs = np.concatenate([np.linspace(-27, -22, 14)[:-1], np.linspace(-22, BAY['lip'] - 1.02, 44)])
    shell = np.array([section(hull_at(z), A) for z in zs])
    s.add(grid(shell, cls=np.where(np.tile((A / TAU > 0.555) & (A / TAU < 0.945), len(zs)), KEEL, SHELL), cap=(True, False), angle=50,
               uvw=np.stack([np.repeat(zs, 88), np.tile(A, len(zs))], 1)))
    # The lip: a rolled collar, a chequered band sunk into it, a lit edge, then the hangar.
    lip = BAY['lip']
    collar = [section(hull_at(lip - 1.02), A), section(hull_at(lip - 1.00), A, 1.022), section(hull_at(lip - 0.92), A, 1.030), section(hull_at(lip - 0.86), A, 1.022), section(hull_at(lip - 0.85), A, 1.004)]
    s.add(grid(collar, cls=RIM, angle=60))
    front = [section(hull_at(lip - 0.24), A, 1.004), section(hull_at(lip - 0.23), A, 1.024), section(hull_at(lip - 0.08), A, 1.030), section(hull_at(lip), A, 1.012), section(hull_at(lip), A, 0.965)]
    s.add(grid(front, cls=RIM, angle=60))
    band = around(144)
    rows = [section(hull_at(z), band, 1.006) for z in np.linspace(lip - 0.86, lip - 0.23, 3)]
    g = grid(rows)
    for name, odd in (('Chequer_light', 0), ('Chequer_dark', 1)):
        s.light(name, Part(g.v, [f for i, f in enumerate(g.f) if (i % 144 // 4 + i // 144) % 2 == odd]))
    s.light('Lamp_yellow', grid([section(hull_at(lip), A, 0.965), section((lip - 0.10, *bay_at(lip)[1:]), A, 1.03)]))
    inner = [section(bay_at(z), A, k) for z, k in [(lip - 0.10, 1.03), (lip - 0.30, 1.0)]] + [section(bay_at(z), A) for z in np.linspace(lip - 0.5, -BAY['deep'], 14)]
    s.add(grid(inner, cls=np.where(np.tile((A / TAU > 0.60) & (A / TAU < 0.90), len(inner)), DECK, BAYWALL), angle=40, uvw=np.stack([np.repeat([p[0, 2] for p in inner], 88), np.tile(A, len(inner))], 1)).copy(out=-1))
    s.add(box(BAY['x'] * 2, BAY['top'] + 0.4, 0.12, 0, BAY['top'] / 2 - 0.1, -BAY['deep'], cls=BAYWALL))
    s.add(box(3.0, 2.7, 0.16, 0, 1.25, -BAY['deep'] + 0.10, bevel=0.06, cls=FRAME), box(2.5, 2.3, 0.10, 0, 1.15, -BAY['deep'] + 0.20, bevel=0.03, cls=DARK))
    s.light('Lamp_cyan', box(2.7, 0.05, 0.05, 0, 2.52, -BAY['deep'] + 0.24))
    for i in range(6):                                          # frames along the hangar, every other one lit
        z = -10.6 + i * 1.62
        arc = around(46, -0.16, math.pi + 0.16, closed=False)
        outer, mid = section(bay_at(z), arc, 1.0), section(bay_at(z), arc, 0.955)
        d = arr(0, 0, 0.17)
        s.add(grid([outer - d, mid - d * 0.8, mid + d * 0.8, outer + d], closed=False, cls=FRAME, angle=40).copy(out=-1))
        s.light('Lamp_warm', grid([section(bay_at(z), arc, 0.951) - arr(0, 0, 0.045), section(bay_at(z), arc, 0.951) + arr(0, 0, 0.045)], closed=False))
    for side in (1, -1):
        s.light('Lamp_cyan', box(0.08, 0.05, BAY['deep'] - 1.2, side * 1.35, -0.21, -BAY['deep'] / 2 - 0.7))
        for z, w in ((-9.6, 1.1), (-7.9, 0.8), (-5.2, 1.0)):       # lockers against the wall
            s.add(box(0.42, 1.15, w, side * 2.32, 0.32, z, bevel=0.05, cls=GREEBLE))
    # The canopy: dark glass in a pale frame.
    def blade(u, k, w, lift):
        z = lerp(-19.2, -3.2, u)
        h, swell = hull_at(z), np.sin(np.pi * u ** 0.8) ** 0.7
        return np.stack([np.cos(k) * w * swell, h[2] - 0.22 + np.sin(k) * lift * swell, np.full(len(k), z + h[5] * 0.6)], 1)
    k = around(22, 0, math.pi, closed=False)
    us = np.linspace(0.004, 0.996, 52)
    s.add(grid([blade(u, k, 1.03, 0.82) for u in us], closed=False, cls=GLASS, angle=60))
    for u in np.linspace(0.12, 0.9, 7):
        s.add(grid([blade(u - 0.006, k, 1.02, 0.81), blade(u - 0.005, k, 1.08, 0.87), blade(u + 0.005, k, 1.08, 0.87), blade(u + 0.006, k, 1.02, 0.81)], closed=False, cls=RIM, angle=40))
    for side in (0, 1):
        edge = np.array([blade(u, np.array([0.02 if side == 0 else math.pi - 0.02]), 1.10, 0.9)[0] for u in us])
        s.add(sweep(edge + arr(0, 0.02, 0), (0.10, 0.09), 8, up=(0, 1, 0), cls=RIM))
    s.add(sweep([blade(u, np.array([math.pi / 2]), 1, 0.84)[0] for u in us[4:-4]], (0.07, 0.05), 6, up=(0, 1, 0), cls=RIM))
    # Light lines and two rows of windows.
    def line(a, z0, z1, r, name):
        pts, out = zip(*(on_hull(z, a, 0.005) for z in np.linspace(z0, z1, 54)))
        s.light(name, sweep(np.array(pts), r, 5, cap=True))
    for a in (0.36, math.pi - 0.36):
        line(a, -25.5, -2.6, 0.045, 'Lamp_yellow')
    for a in (-0.36, math.pi + 0.36):
        line(a, -25, -3, 0.03, 'Lamp_cyan')
    rnd = np.random.default_rng(4)
    for side in (1, -1):
        for row, height in enumerate((3.22, 2.66)):
            for z in np.arange(-20.2, -3.6, 0.46) + row * 0.23:
                a = np.linspace(0, 0.8, 200)
                p, n = on_hull(z, a if side > 0 else math.pi - a)
                i = np.argmin(np.abs(p[:, 1] - height))
                p, n = p[i], n[i]
                t = np.cross(arr(0, 1, 0), n)
                t /= np.linalg.norm(t)
                up = np.cross(n, t)
                pane = lambda w, h, lift: np.array([p + n * lift + t * w * c + up * h * d for c, d in ((-1, -0.55), (-0.7, -1), (0.7, -1), (1, -0.55), (1, 0.55), (0.7, 1), (-0.7, 1), (-1, 0.55))])
                s.add(grid([pane(0.185, 0.150, -0.01), pane(0.175, 0.140, 0.022), pane(0.145, 0.110, 0.022), pane(0.145, 0.110, -0.004)], cls=RIM, angle=30))
                g = pane(0.146, 0.111, 0.004)
                if rnd.random() < 0.84:
                    s.light('Lamp_window', Part(g, [list(range(8))]))
                else:
                    s.add(Part(g, [list(range(8))], cls=GLASS))
    # Wings, faired into the hull, with pods.
    for side in (1, -1):
        rings = []
        for u in np.concatenate([[-0.10, -0.05], np.linspace(0, 1, 26)]):
            v = max(u, 0)
            x, f, b = lerp(3.0, 9.4, u), lerp(-9.5, -20.4, v ** 0.85), lerp(-21, -23.6, v)
            flare = smooth(0.16, -0.08, u)
            y, thick = 1.1 - v * v * 1.3, lerp(0.42, 0.10, v ** 0.6) + flare * 0.55
            f, b = f + flare * 1.3, b - flare * 0.6
            a = around(30)
            c = np.cos(a)
            rings.append(np.stack([np.full(30, side * x), y + np.sin(a) * thick * (0.55 + 0.45 * c) * (1 - np.clip(-c, 0, 1) ** 8 * 0.6), (f + b) / 2 + c * (f - b) / 2], 1))
        if side < 0:
            rings = [r[::-1] for r in rings]
        s.add(grid(rings, cls=np.where(np.repeat(np.arange(28), 30) > 25, TIP, np.where(np.tile(around(30) > math.pi if side > 0 else around(30)[::-1] > math.pi, 28), KEEL, SHELL)), angle=50,
                   uvw=np.stack([np.repeat(np.arange(28) * 0.24, 30), np.tile(np.cos(around(30)) * 3 + 9, 28)], 1)))
        body = [(0.30, -27.0), (0.44, -27.25), (0.52, -27.15), (0.60, -26.5), (0.71, -25.0), (0.74, -23.6), (0.70, -21.6), (0.60, -19.9), (0.44, -18.6), (0.24, -17.8), (0.02, -17.45)]
        s.add(lathe(body, 36, 'z', cls=POD, angle=40).move(side * 9.4, -0.2))
        for z, r in ((-24.6, 0.745), (-20.6, 0.665)):
            s.add(lathe([(r - 0.03, z - 0.10), (r + 0.03, z - 0.08), (r + 0.03, z + 0.08), (r - 0.03, z + 0.10)], 36, 'z', cls=RIM, angle=30).move(side * 9.4, -0.2))
        s.add(lathe([(0.40, -27.1), (0.34, -26.7), (0.12, -26.55), (0.10, -26.9), (0.02, -27.05)], 28, 'z', cls=NOZZLE).copy(out=-1).move(side * 9.4, -0.2))
        s.light('Lamp_ice', lathe([(0.36, -26.86), (0.11, -26.80)], 28, 'z').move(side * 9.4, -0.2))
        s.light('Lamp_yellow', torus(0.47, 0.035, 36, 6).move(side * 9.4, -0.2, -27.24))
        for y, z in ((0.55, -22.4), (-0.95, -22.4)):              # small fins on the pods
            fin = prism([(-1.5, 0), (1.2, 0), (0.1, 0.72 if y > 0 else -0.55), (-1.3, 0.72 if y > 0 else -0.55)], 0.07, 0.02, cls=SHELL).turn('y', -math.pi / 2)
            s.add(fin.move(side * 9.4, y - 0.05 * np.sign(y), z))
        s.light('Lamp_green' if side > 0 else 'Lamp_red', lathe([(0.0005, 0.11), (0.08, 0.08), (0.11, 0.0), (0.08, -0.08), (0.0005, -0.11)], 10, 'x').move(side * 10.13, -0.2, -20.8))
        # Air scoops and hatches that sit on the hull.
        for z, a, w, d in ((-14.5, 0.95, 0.55, 1.6), (-10.2, 0.95, 0.42, 1.0), (-17.4, 0.85, 0.42, 1.1)):
            a = a if side > 0 else math.pi - a
            p, n = on_hull(z, a)
            b = box(w, 0.16, d, bevel=0.06, segments=3, cls=GREEBLE).turn('z', -side * (math.pi / 2 - math.atan2(n[1], abs(n[0]))))
            s.add(b.move(*p))
    for x, z, h in ((0.0, -20.6, 1.1), (0.0, -21.4, 0.7)):        # aerials
        s.add(sweep([(x, hull_at(z)[2] - 0.05, z), (x, hull_at(z)[2] + h, z - 0.35)], [(0.05, 0.05), (0.012, 0.012)], 6, 2, cls=RIM))
    # The drive ring: a spoked wheel, turning about z.
    big = 6.6
    a = around(120)
    tread = [(big - 0.20, -0.36), (big - 0.05, -0.46), (big + 0.17, -0.42), (big + 0.24, -0.24), (big + 0.24, 0.24), (big + 0.17, 0.42), (big - 0.05, 0.46), (big - 0.20, 0.36), (big - 0.25, 0.18), (big - 0.25, -0.18), (big - 0.20, -0.36)]
    ring = [lathe(tread, 120, 'z', cls=SHELL, angle=25), lathe([(2.86, -0.16), (3.0, -0.24), (3.14, -0.16), (3.14, 0.16), (3.0, 0.24), (2.86, 0.16), (2.86, -0.16)], 72, 'z', cls=KEEL, angle=40)]
    for i in range(14):
        t = i / 14 * TAU
        ring.append(box(0.34, 0.9, 1.02, big + 0.06, 0, 0, bevel=0.07, segments=2, cls=GREEBLE).turn('z', t))
    for i in range(28):
        t, o = i / 28 * TAU, 0.55 if i % 2 else -0.55
        z = 0.14 if i % 2 else -0.14
        ring.append(sweep([(math.cos(t + o) * 3.08, math.sin(t + o) * 3.08, z), (math.cos(t) * (big - 0.2), math.sin(t) * (big - 0.2), z * 0.4)], [(0.055, 0.02)] * 2, 6, 2, up=(0, 0, 1), cap=False, cls=RIM))
    where = arr(0, 1.9, -21.2)
    for p in ring:
        p.node = 'drive'
        s.add(p.move(*where))
    s.light('Lamp_ice', lathe([(big - 0.262, -0.07), (big - 0.262, 0.07)], 120, 'z').move(*where), node='drive')
    s.light('Lamp_yellow', lathe([(big + 0.252, 0.05), (big + 0.252, -0.05)], 120, 'z').move(*where), node='drive')
    s.origins = {'drive': where}
    return s


# ---------- horizon ship ----------

BLOCK = np.array([(-19.6, 3.3, 5.2, -1.2, 1.3), (-18.2, 4.3, 6.1, -2.1, 1.7), (-12, 5.0, 6.6, -2.6, 2.0), (-6, 5.1, 6.7, -2.7, 2.0), (-3.4, 4.8, 6.4, -2.4, 1.9)])
MID = 2.05


def octagon(row, grow=0.0):
    _, w, top, low, c = row
    w, top, low, c = w + grow, top + grow, low - grow, c + grow * 0.59
    z = row[0]
    pts = [(w, top - c), (w - c, top), (-(w - c), top), (-w, top - c), (-w, low + c), (-(w - c), low), (w - c, low), (w, low + c)]
    return np.array([(x, y, z) for x, y in pts])


def rounded(ring, r=0.16, steps=3):
    """Round the corners of an outline."""
    out, n = [], len(ring)
    for i in range(n):
        p, a, b = ring[i], ring[i - 1], ring[(i + 1) % n]
        u, v = (a - p) / np.linalg.norm(a - p), (b - p) / np.linalg.norm(b - p)
        s, e = p + u * r, p + v * r
        out += [(1 - t) ** 2 * s + 2 * t * (1 - t) * p + t * t * e for t in np.linspace(0, 1, steps + 1)]
    return np.array(out)


def block_at(z):
    return (z, *[np.interp(z, BLOCK[:, 0], BLOCK[:, k]) for k in range(1, 5)])


def horizon():
    s = Ship('horizon-ship')
    n = 32                                                      # points in a rounded octagon

    def rings(rows, cls, r=0.16, angle=30, **kw):
        g = grid([rounded(octagon(q, k), r) for q, k in rows], angle=angle, **kw)
        g.cls = cls
        g.uvw = np.stack([g.v[:, 2], np.tile(np.arange(n) / n * 8, len(rows))], 1)
        return g
    # The pressure hull, stepped where the ribs sit.
    zs = np.linspace(-19.6, -4.2, 18)
    s.add(rings([(block_at(z), 0) for z in zs], SHELL, cap=(True, False)))
    # Armour plates standing off the hull between the ribs, with the seams glowing in the gaps.
    bays = [(-17.35, -16.95), (-15.80, -14.42), (-14.18, -12.78), (-11.60, -10.32), (-10.08, -8.78), (-7.60, -6.72), (-6.48, -4.95)]
    flat = [(0, 1), (2, 3), (3, 4), (4, 5), (5, 6), (6, 7), (7, 0), (1, 2)]
    for z0, z1 in bays:
        if z1 - z0 < 0.6:
            continue
        for i, j in flat:
            def corner(z, k, lift, shrink):
                o = octagon(block_at(z), lift)
                a, b = o[i], o[j]
                return lerp(a, b, shrink) if k == 0 else lerp(b, a, shrink)
            length = np.linalg.norm(octagon(block_at(z0))[i] - octagon(block_at(z0))[j])
            cuts = [(0.0, 0.485), (0.515, 1.0)] if length > 3.2 else [(0.0, 1.0)]
            for t0, t1 in cuts:
                def quad(lift, edge):
                    out = []
                    for z, t in ((z0 + edge, t0), (z0 + edge, t1), (z1 - edge, t1), (z1 - edge, t0)):
                        o = octagon(block_at(z), lift)
                        pad = (edge + 0.05) / length
                        out.append(lerp(o[i], o[j], np.clip(t, t0 + pad, t1 - pad)))
                    return np.array(out)
                low, mid, top = quad(-0.03, 0.0), quad(0.13, 0.0), quad(0.20, 0.07)
                g = Part(np.vstack([low, mid, top]), [[a + k, a + (k + 1) % 4, a + 4 + (k + 1) % 4, a + 4 + k] for a in (0, 4) for k in range(4)] + [[8, 9, 10, 11]], cls=SHELL, angle=20)
                nrm = np.cross(top[1] - top[0], top[3] - top[0])
                if nrm @ (top.mean(0) - arr(0, MID, top[0][2])) < 0:
                    g.f = [f[::-1] for f in g.f]
                g.uvw = np.stack([g.v[:, 2], np.full(len(g.v), i + t0)], 1)
                s.add(g)
    for z in (-17.15, -14.30, -10.20, -6.60):                       # seams
        s.light('Seam', rings([(block_at(z - 0.10), 0.055), (block_at(z + 0.10), 0.055)], 0))
    for side in (1, -1):
        for y0 in (0.9, 3.2):
            for z0, z1 in bays[1:]:
                w = [block_at(z)[1] + 0.225 for z in (z0 + 0.10, z1 - 0.10)]
                s.light('Seam', Part([(side * w[0], y0 - 0.05, z0 + 0.10), (side * w[0], y0 + 0.05, z0 + 0.10), (side * w[1], y0 + 0.05, z1 - 0.10), (side * w[1], y0 - 0.05, z1 - 0.10)], [[0, 1, 2, 3][::side]]))
    # Ribs: deep box frames with flanges.
    for z in (-16.4, -12.2, -8.2):
        q = lambda d: block_at(z + d)
        s.add(rings([(q(-0.52), -0.02), (q(-0.52), 0.16), (q(-0.44), 0.22), (q(-0.30), 0.24), (q(-0.28), 0.50), (q(-0.20), 0.60), (q(0.20), 0.60), (q(0.28), 0.50), (q(0.30), 0.24), (q(0.44), 0.22), (q(0.52), 0.16), (q(0.52), -0.02)], RIB, 0.24, 25))
        o = octagon(block_at(z), 0.60)
        for i in range(8):                                      # clamps at the corners, bolts along the flats
            c = o[i] - arr(0, MID, z)
            a = math.atan2(c[1], c[0])
            s.add(box(0.30, 0.62, 0.72, 0, 0, 0, bevel=0.07, cls=GREEBLE).turn('z', a).move(*(o[i] - arr(math.cos(a), math.sin(a), 0) * 0.10)))
            m = (o[i] + o[(i + 1) % 8]) / 2
            d = o[(i + 1) % 8] - o[i]
            nrm = arr(d[1], -d[0], 0) / np.linalg.norm(d)
            nrm *= np.sign(nrm @ (m - arr(0, MID, z)))
            if np.linalg.norm(d) > 2:
                s.add(box(0.12, 0.9, 0.30, 0, 0, 0, bevel=0.04, cls=GREEBLE).turn('z', math.atan2(nrm[1], nrm[0])).move(*m))
    for k in range(8):                                          # the longerons that tie the cage
        pts = [octagon(block_at(z), 0.46)[k] for z in (-17.4, -12.2, -7.5)]
        for a, b in zip(pts, pts[1:]):
            s.add(sweep([a, lerp(a, b, 0.5), b], [(0.15, 0.15), (0.12, 0.12), (0.15, 0.15)], 8, 5, cls=RIB))
    # The heat shield: overlapping rows of thick tiles over a dark carrier.
    face = [(-4.3, 5.0, 6.6, -2.6, 1.9), (-3.5, 6.5, 7.9, -3.9, 2.5), (-2.5, 6.6, 8.0, -4.0, 2.5), (-1.55, 5.5, 7.0, -2.9, 2.1), (BAY['lip'] - 0.02, 3.9, 5.5, -1.45, 1.3), (BAY['lip'] - 0.02, 2.80, 4.44, -0.38, 0.45)]
    s.add(rings([(f, -0.10) for f in face], DARK, 0.10))

    def tiles(a, b, count, thick, cls, gap=0.045):
        """Plates laid between two octagons, split along each side."""
        A_, B_ = octagon(a), octagon(b)
        for i in range(8):
            j = (i + 1) % 8
            for k in range(count[i % 2] if isinstance(count, tuple) else count):
                m = count[i % 2] if isinstance(count, tuple) else count
                t0, t1 = k / m, (k + 1) / m
                q = np.array([lerp(A_[i], A_[j], t0), lerp(A_[i], A_[j], t1), lerp(B_[i], B_[j], t1), lerp(B_[i], B_[j], t0)])
                c = q.mean(0)
                nrm = np.cross(q[1] - q[0], q[3] - q[0])
                nrm /= np.linalg.norm(nrm)
                if nrm @ (c - arr(0, MID, -6)) < 0:
                    nrm = -nrm
                inset = lambda d: np.array([p + (c - p) / np.linalg.norm(c - p) * d for p in q])
                base, up, top = inset(gap) - nrm * 0.06, inset(gap) + nrm * (thick - 0.05), inset(gap + 0.06) + nrm * thick
                g = Part(np.vstack([base, up, top]), [[r + e, r + (e + 1) % 4, r + 4 + (e + 1) % 4, r + 4 + e] for r in (0, 4) for e in range(4)] + [[8, 9, 10, 11]], cls=cls, angle=20)
                if np.cross(top[1] - top[0], top[3] - top[0]) @ nrm < 0:
                    g.f = [f[::-1] for f in g.f]
                g.uvw = np.tile(arr(i * 3 + k + a[0], i), (12, 1))
                s.add(g)
    tiles(face[2], (-2.05, 6.08, 7.52, -3.47, 2.31), (3, 2), 0.13, TILE)
    tiles((-2.02, 6.04, 7.48, -3.43, 2.29), face[3], (3, 2), 0.13, TILE)
    tiles((-1.46, 5.36, 6.88, -2.78, 2.05), (BAY['lip'] - 0.02, 4.02, 5.62, -1.57, 1.34), (3, 1), 0.12, TILE)
    tiles(face[1], face[2], (3, 2), 0.10, RIB)
    tiles((-4.2, 5.12, 6.72, -2.72, 1.95), (-3.56, 6.36, 7.78, -3.78, 2.46), (2, 1), 0.08, FRAME)
    for f in ((-2.47, 6.58, 7.98, -3.98, 2.49), (-1.47, 5.42, 6.93, -2.83, 2.07)):
        o = octagon(f, 0.02)
        for i in range(8):
            s.light('Seam', sweep([o[i], o[(i + 1) % 8]], 0.055, 6, 2, cls=0))
    s.light('Seam', rings([((-4.78, *block_at(-4.78)[1:]), 0.10), ((-4.58, *block_at(-4.58)[1:]), 0.10)], 0))
    # Bay: chequered lip in a steel surround, then heavy frames.
    m = BAY['lip']
    surround = [(m + 0.02, 3.84, 5.44, -0.50, 0.75), (m + 0.10, 3.76, 5.36, -0.46, 0.72), (m + 0.10, 3.70, 5.30, -0.44, 0.70)]
    s.add(rings([(f, 0) for f in surround], RIB, 0.05))
    for i in range(15):
        for j in range(2):
            s.light('Chequer_dark' if (i + j) % 2 else 'Chequer_light', box(0.375, 0.315, 0.05, -2.66 + i * 0.38, 4.62 + j * 0.32, m + 0.06, bevel=0.012, segments=1))
    for side in (1, -1):
        for i in range(12):
            for j in range(2):
                s.light('Chequer_dark' if (i + j) % 2 else 'Chequer_light', box(0.315, 0.375, 0.05, side * (2.98 + j * 0.32), 0.05 + i * 0.38, m + 0.06, bevel=0.012, segments=1))
    room = [(z, BAY['x'] + 0.05, 4.42, -0.34, 0.45) for z in np.linspace(m, -BAY['deep'], 10)]
    g = rings([(f, 0) for f in room], BAYWALL, 0.06)
    g.out = -1
    g.cls = np.where((g.v[:, 1] < -0.3), DECK, BAYWALL)
    s.add(g, box(5.5, 4.8, 0.12, 0, 2, -BAY['deep'], cls=BAYWALL), box(3.1, 3.0, 0.18, 0, 1.3, -BAY['deep'] + 0.1, bevel=0.07, cls=RIB), box(2.5, 2.5, 0.10, 0, 1.2, -BAY['deep'] + 0.22, bevel=0.03, cls=DARK))
    for i in range(4):
        z = -10 + i * 2.5
        o = octagon((z, BAY['x'] - 0.10, 4.27, -0.34, 0.45))
        for k in (7, 0, 1, 2, 3):
            a, b = o[k], o[(k + 1) % 8]
            s.add(sweep([a, b], (0.17, 0.15), 4, 2, up=(0, 0, 1), power=8, cls=FRAME, angle=20))
        s.light('Lamp_warm', box(3.6, 0.05, 0.14, 0, 4.09, z))
        for side in (1, -1):
            s.light('Lamp_warm', box(0.05, 2.2, 0.12, side * (BAY['x'] - 0.29), 2.1, z))
            s.add(box(0.30, 0.9, 1.5, side * 2.45, 0.2, z + 1.25, bevel=0.05, cls=GREEBLE), sweep([(side * 2.62, 3.5, z), (side * 2.60, 3.42, z + 1.2), (side * 2.62, 3.5, z + 2.4)], 0.06, 6, 8, cls=DARK))
    for side in (1, -1):
        s.light('Seam', box(0.08, 0.05, BAY['deep'] - 1.4, side * 1.35, -0.21, -BAY['deep'] / 2 - 0.8), node='baylights')
    # Engines: bells with cooling hoops, on a thrust plate.
    s.add(rings([((-19.6, 3.3, 5.2, -1.2, 1.3), 0.05), ((-19.95, 3.2, 5.1, -1.1, 1.3), 0.0)], RIB, 0.16, cap=(False, True)))
    for x in (-1.75, 1.75):
        for y in (0.25, 3.75):
            bell = [(0.92, -19.7), (0.98, -20.1), (1.22, -20.5), (1.50, -21.0), (1.68, -21.6), (1.74, -21.95), (1.80, -21.98), (1.80, -21.80), (1.62, -21.2)]
            inner = [(1.74, -21.95), (1.64, -21.6), (1.44, -21.0), (1.16, -20.62)]
            s.add(lathe(bell[:7], 40, 'z', cls=NOZZLE, angle=40).move(x, y), lathe(inner, 40, 'z', cls=DARK, angle=40).copy(out=-1).move(x, y))
            for r, z in ((1.30, -20.55), (1.47, -20.88), (1.61, -21.22), (1.71, -21.60)):
                s.add(torus(r + 0.02, 0.055, 40, 6, cls=RIB).move(x, y, z))
            s.add(torus(1.78, 0.10, 40, 8, cls=RIB).move(x, y, -21.92))
            s.light('Engine', lathe([(1.30, -20.80), (0.70, -20.62), (0.0005, -20.55)], 32, 'z').move(x, y), node='engines')
            s.light('Seam', torus(1.38, 0.035, 36, 5).move(x, y, -20.98))
            for t in range(3):
                a = t / 3 * TAU + 0.5
                s.add(sweep([(x + math.cos(a) * 1.0, y + math.sin(a) * 1.0, -19.7), (x + math.cos(a) * 1.5, y + math.sin(a) * 1.5, -20.25), (x + math.cos(a) * 1.56, y + math.sin(a) * 1.56, -20.9)], 0.05, 6, 8, cls=RIB))
    # Radiator fins, set like the legs of a Y.
    for turn in range(3):
        foot, tip, low, high = (6.4 if turn else 6.5), (9.9 if turn else 10.0), -18.6, -9.6
        group, lights = [], []
        edge = [(low, foot - 1.2), (high, foot - 1.2), (high - 2.6, tip), (low + 0.6, tip)]
        for x in (-0.34, 0.34):
            group.append(prism(edge, 0.10, 0.03, segments=1, cls=FIN).turn('y', -math.pi / 2).move(x))
        group.append(prism([(low + 0.2, foot - 1.2), (high - 0.4, foot - 1.2), (high - 1.0, foot + 0.35), (low + 0.3, foot + 0.35)], 1.05, 0.14, cls=RIB).turn('y', -math.pi / 2))
        for i in range(7):
            u = i / 6
            z0, z1 = lerp(low + 0.9, high - 1.6, u), lerp(low + 1.1, high - 3.2, u)
            for x in (-0.405, 0.405):
                lights.append(sweep([(x, foot + 0.30, z0), (x, tip - 0.3, z1)], (0.03, 0.045), 4, 2, up=(1, 0, 0)))
                group.append(sweep([(x, foot + 0.30, z0 + 0.45), (x, tip - 0.2, z1 + 0.40)], (0.05, 0.05), 4, 2, up=(1, 0, 0), cls=FIN))
        group += [sweep([(0, tip, low + 0.5), (0, tip, high - 2.5)], (0.42, 0.13), 8, 2, up=(0, 1, 0), power=4, cls=RIB), sweep([(0, tip, high - 2.6), (0, foot - 0.4, high - 0.35)], (0.42, 0.15), 8, 2, up=(0, 1, 0), power=4, cls=RIB),
                  sweep([(0, tip, low + 0.6), (0, foot - 0.4, low + 0.05)], (0.42, 0.13), 8, 2, up=(0, 1, 0), power=4, cls=RIB)]
        about = (0, MID, 0)
        s.add(*[p.turn('z', turn / 3 * TAU, about) for p in group])
        s.light('Seam', *[p.turn('z', turn / 3 * TAU, about) for p in lights])
    # Fittings between the ribs.
    rnd = np.random.default_rng(9)
    for z0, z1 in bays[1:]:
        for _ in range(9):
            i, j = flat[rnd.integers(0, 8)]
            z, t = rnd.uniform(z0 + 0.35, z1 - 0.35), rnd.uniform(0.15, 0.85)
            o = octagon(block_at(z), 0.20)
            p, d = lerp(o[i], o[j], t), o[j] - o[i]
            nrm = arr(d[1], -d[0], 0) / np.linalg.norm(d)
            nrm *= np.sign(nrm @ (p - arr(0, MID, z)))
            if abs(p[0]) > 4.8 and min(abs(p[1] - 0.9), abs(p[1] - 3.2)) < 0.35:
                continue
            w, h = rnd.uniform(0.25, 0.8), rnd.uniform(0.2, 0.6)
            s.add(box(rnd.uniform(0.10, 0.24), h, w, bevel=0.03, segments=1, cls=GREEBLE).turn('z', math.atan2(nrm[1], nrm[0])).move(*p))
    # The field ring: emitters carried on a braced hoop. Turns about z.
    r0, where, ring = 8.7, arr(0, MID, -5.5), []
    hoop = [(r0 - 0.16, -0.34), (r0 + 0.02, -0.40), (r0 + 0.17, -0.30), (r0 + 0.20, 0.0), (r0 + 0.17, 0.30), (r0 + 0.02, 0.40), (r0 - 0.16, 0.34), (r0 - 0.20, 0.0), (r0 - 0.16, -0.34)]
    ring.append(lathe(hoop, 144, 'z', cls=RIB, angle=25))
    for i in range(12):
        t = i / 12 * TAU
        shell = [box(0.95, 1.7, 1.25, r0 + 0.05, 0, 0, bevel=0.14, segments=2, cls=TILE if i % 3 == 0 else SHELL), box(0.7, 0.22, 1.36, r0 + 0.05, 0.60, 0, bevel=0.05, cls=RIB), box(0.7, 0.22, 1.36, r0 + 0.05, -0.60, 0, bevel=0.05, cls=RIB),
                 box(0.20, 1.24, 0.46, r0 - 0.42, 0, 0, bevel=0.05, cls=FRAME)]
        for q in shell:
            ring.append(q.turn('z', t))
        for z in (0.46, -0.46):
            ring.append(sweep([(math.cos(t + a) * (r0 + 0.02), math.sin(t + a) * (r0 + 0.02), z) for a in np.linspace(0.10, TAU / 12 - 0.10, 6)], 0.045, 5, cls=DARK))
        s.light('Ring_ice', box(0.05, 1.05, 0.26, r0 - 0.54, 0, 0).turn('z', t).move(*where), node='ring')
        s.light('Ring_cyan', box(0.05, 0.9, 0.9, r0 + 0.53, 0, 0, bevel=0.0).turn('z', t).move(*where), node='ring')
        for z in (0.645, -0.645):
            s.light('Ring_cyan', box(0.5, 0.8, 0.03, r0 + 0.05, 0, z).turn('z', t).move(*where), node='ring')
    for p in ring:
        p.node = 'ring'
        s.add(p.move(*where))
    s.light('Ring_violet', lathe([(r0 - 0.215, 0.13), (r0 - 0.215, -0.13)][::-1], 144, 'z').move(*where), node='ring')
    s.light('Ring_cyan', lathe([(r0 + 0.215, 0.07), (r0 + 0.215, -0.07)], 144, 'z').move(*where), node='ring')
    # The bay doors, each hung at its outer edge. They are baked well clear of the ship, then put back.
    s.origins = {'ring': where}
    for side, name in ((-1, 'door_l'), (1, 'door_r')):
        w, at = 2.74, arr(side * 60, 0, 0)
        door = [box(w, 4.76, 0.26, -side * w / 2, 0, 0, bevel=0.05, cls=TILE)]
        for i in range(4):
            door.append(box(w - 0.3, 0.20, 0.44, -side * w / 2, -1.8 + i * 1.2, 0, bevel=0.06, cls=RIB))
        door.append(box(0.24, 4.5, 0.40, -side * 0.35, 0, 0, bevel=0.06, cls=GREEBLE))
        for p in door:
            p.node = name
            s.add(p.move(*at))
        s.light('Seam', box(0.07, 4.6, 0.32, -side * (w - 0.04), 0, 0).move(*at), node=name)
        s.origins[name] = at
    return s


# ---------- surfaces ----------

COLOURS = {SHELL: '#b9bfdf', KEEL: '#23264f', DARK: '#15142a', BAYWALL: '#a9aed2', DECK: '#494c7c', GLASS: '#0b1836', FRAME: '#7a7fa8', RIM: '#8d93bd', NOZZLE: '#3a3c5c', TILE: '#8f5638', RIB: '#8b8595',
           FIN: '#37323f', POD: '#b9bfdf', TIP: '#ffd23f', GREEBLE: '#7f85ad', WINDOWBED: '#20224a'}
ARMOUR = {SHELL: '#57525f', KEEL: '#35313c', DARK: '#1c1922', BAYWALL: '#857f8e', DECK: '#3a3644', FRAME: '#46414e', NOZZLE: '#4b4048', GREEBLE: '#625c68', RIB: '#8b8595'}
ROUGH = {SHELL: 0.34, KEEL: 0.40, DARK: 0.75, BAYWALL: 0.55, DECK: 0.6, GLASS: 0.05, FRAME: 0.5, RIM: 0.25, NOZZLE: 0.35, TILE: 0.62, RIB: 0.42, FIN: 0.55, POD: 0.30, TIP: 0.35, GREEBLE: 0.45, WINDOWBED: 0.5}
METAL = {RIM: 0.9, NOZZLE: 0.9, RIB: 0.75, GREEBLE: 0.4, FRAME: 0.4, SHELL: 0.0, FIN: 0.5}
ARMOUR_METAL = {**METAL, SHELL: 0.55, TILE: 0.15, GREEBLE: 0.7}


def panels(u, v, pu, pv, seed, offset=0.5, width=0.03):
    """A brick layout: which plate a point is on, and how near its edge, in the units of u and v."""
    row = np.floor(v / pv)
    shift = np.where(row % 2 == 0, 0, offset) + noise(np.stack([row, row * 0, row * 0 + seed], 1) + 0.5, seed) * 0.6
    x = u / pu + shift
    col = np.floor(x)
    edge = np.minimum(np.minimum(x - col, 1 - (x - col)) * pu, np.minimum(v / pv - row, 1 - (v / pv - row)) * pv)
    pick = noise(np.stack([col * 7.3, row * 3.1, col * 0 + seed], 1) + 0.37, seed + 5)
    return pick, 1 - smooth(width * 0.5, width, edge), edge


def flat_axes(p, n):
    """Lay points on the plane they mostly face."""
    a = np.abs(n)
    side = (a[:, 0] >= a[:, 1]) & (a[:, 0] >= a[:, 2])
    top = ~side & (a[:, 1] >= a[:, 2])
    u = np.where(side | top, p[:, 2], p[:, 0])
    v = np.where(side, p[:, 1], np.where(top, p[:, 0], p[:, 1]))
    return u, v


def surface(ship, maps):
    armoured = ship.name.startswith('horizon')
    p, cls, ao = maps['position'], np.round(maps['cls']).astype(int), maps['ao']
    geo, out = maps['normal'], maps['bevel'].copy()
    edge = smooth(0.012, 0.10, 1 - (geo * out).sum(1)) * smooth(0.45, 0.8, ao)            # rounded edges that stick out catch the wear
    n = len(p)
    names = {**COLOURS, **(ARMOUR if armoured else {})}
    metal_of = ARMOUR_METAL if armoured else METAL
    col, rough, metal = np.zeros((n, 3)), np.zeros(n), np.zeros(n)
    for c in range(1, 17):
        m = cls == c
        col[m], rough[m], metal[m] = linear(names.get(c, '#808080')), ROUGH[c], metal_of.get(c, 0.0)
    height = lambda q, N, uv: _relief(ship, q, N, uv, cls, armoured)
    pick, line, rivet, _ = height(p, geo, maps['panel'])
    tone = np.ones(n)
    plated = np.isin(cls, (SHELL, KEEL, POD, TILE, BAYWALL, DECK, FIN, NOZZLE, GREEBLE, RIB))
    tone[plated] = 0.86 + 0.28 * pick[plated] if armoured else 0.93 + 0.14 * pick[plated]
    col *= tone[:, None]
    dirt = fbm(p * arr(0.9, 0.9, 0.35), 5, 3)
    streak = fbm(p * arr(3.0, 3.0, 0.22), 4, 8)                # drawn out along the ship
    cloud = smooth(0.42, 0.72, dirt * 0.55 + streak * 0.45)
    strength = 0.34 if armoured else 0.13
    grime = np.clip(cloud * strength + (1 - ao) * (0.55 if armoured else 0.30) + line * 0.55, 0, 0.92)
    col = col * (1 - grime[:, None]) + linear('#1a1714' if armoured else '#2a2c4a') * (grime * 0.35)[:, None]
    rough = np.clip(rough + cloud * 0.16 + line * 0.2, 0.03, 1)
    col = lerp(col, linear('#c9bfb8' if armoured else '#eef0ff') * np.ones((n, 1)), (edge * (0.55 if armoured else 0.22) * (0.4 + 0.6 * noise(p * 6, 4)))[:, None] * np.isin(cls, (SHELL, TILE, RIB, GREEBLE, FRAME, KEEL, FIN, NOZZLE))[:, None])
    metal = np.clip(metal + edge * 0.3 * armoured, 0, 1)
    col = lerp(col, col * 0.45, rivet[:, None] * 0.5)
    if armoured:                                                # scorching runs back from the prow; tiles are glazed unevenly
        prow = np.exp(np.minimum(p[:, 2] + 1, 0) * 0.16)
        burn = smooth(0.40, 0.72, fbm(p * arr(0.7, 0.7, 0.2), 4, 14) * 0.6 + streak * 0.4) * (0.25 + 0.75 * prow)
        m = np.isin(cls, (SHELL, TILE, RIB, GREEBLE, FRAME, FIN))
        col[m] = lerp(col[m], col[m] * arr(0.62, 0.40, 0.30), (burn * 0.75)[m][:, None])
        m = cls == TILE
        glaze = fbm(p[m] * 2.2, 4, 31)
        col[m] = col[m] * (0.72 + 0.56 * glaze[:, None]) * lerp(arr(1, 1, 1), arr(1.12, 0.92, 0.80), smooth(0.4, 0.7, glaze)[:, None])
        rough[m] = 0.42 + 0.40 * glaze
        m = cls == NOZZLE                                       # heat tint
        heat = smooth(-19.8, -21.9, p[m][:, 2])
        col[m] = lerp(lerp(linear('#6b5a58') * np.ones((m.sum(), 1)), linear('#5a4a86') * np.ones((m.sum(), 1)), smooth(0.2, 0.6, heat)[:, None]), linear('#1f1d2a') * np.ones((m.sum(), 1)), smooth(0.6, 1.0, heat)[:, None])
        marks = (np.abs(p[:, 0]) > 4.5) & (cls == SHELL)
        text = lay(lettering('H-04', (512, 192), 170), np.where(p[:, 0] > 0, (-8.95 - p[:, 2]) / 1.25 * 1.0 + 0.05 * 0, (p[:, 2] + 10.0) / 1.25) , (2.75 - p[:, 1]) / 0.55 * 0.8 + 0.1) * marks
        col = lerp(col, linear('#cfc4b8') * np.ones((n, 1)), (text * 0.7 * (0.5 + 0.5 * noise(p * 9, 2)))[:, None])
    else:                                                       # markings: a yellow cheat line, the name, warning dashes at the lip
        m = np.isin(cls, (SHELL,)) & (np.abs(p[:, 0]) > 1.5)
        word = lettering('THREADS', (768, 128), 118)
        text = lay(word, np.where(p[:, 0] > 0, (-6.2 - p[:, 2]) / 5.4, (p[:, 2] + 11.6) / 5.4), (2.12 - p[:, 1]) / 0.86) * m * (np.abs(p[:, 0]) > 3.2)
        col = lerp(col, linear('#23264f') * np.ones((n, 1)), text[:, None])
        w = cls == RIM
        rough[w] = 0.22
        t = cls == BAYWALL
        col[t] = lerp(col[t], linear('#ffd23f') * np.ones((t.sum(), 1)), (ribbon(p[t][:, 1], 0.92, 1.02, 0.01) * (np.abs(p[t][:, 0]) > 2.2) * 0.9)[:, None])
    d = cls == DECK                                             # tread marks down the middle of the deck
    col[d] *= (0.72 + 0.28 * smooth(0.05, 0.5, np.abs(np.abs(p[d][:, 0]) - 0.0)))[:, None]
    # Relief: slopes of the panel gaps, plate steps and rivets, on top of the rounded edges.
    T = maps['tan'] - out * (maps['tan'] * out).sum(1, keepdims=True)
    T /= np.maximum(np.linalg.norm(T, axis=1, keepdims=True), 1e-6)
    B, e = np.cross(out, T), 0.012
    h0 = height(p, geo, maps['panel'])[3]
    grads = []
    for D in (T, B):
        q = p + D * e
        uv = maps['panel'].copy()
        uv[:, 0] += D[:, 2] * e
        if not armoured:
            uv[:, 1] += _turn(p, q)
        grads.append((height(q, geo, uv)[3] - h0) / e)
    out = out - T * np.clip(grads[0], -1.2, 1.2)[:, None] - B * np.clip(grads[1], -1.2, 1.2)[:, None]
    out /= np.linalg.norm(out, axis=1, keepdims=True)
    return col, rough, metal, tangent_normals(maps, out)


def _turn(p, q):
    """How far a step moves round the hull, as an angle."""
    c = 1.95
    d = np.arctan2(q[:, 1] - c, q[:, 0]) - np.arctan2(p[:, 1] - c, p[:, 0])
    return (d + math.pi) % TAU - math.pi


def _relief(ship, p, N, uv, cls, armoured):
    """For every point: plate shade, panel gap, rivets, and the height they add up to."""
    n = len(p)
    pick, line, rivet, h = np.full(n, 0.5), np.zeros(n), np.zeros(n), np.zeros(n)

    def lay_out(m, u, v, pu, pv, seed, width, depth, studs=0.0, step=0.0):
        if not m.any():
            return
        k, l, edge = panels(u[m], v[m], pu, pv, seed, width=width)
        pick[m] = k
        line[m] = np.maximum(line[m], l)
        h[m] += -depth * l + step * k
        if studs:
            ring = np.exp(-((edge - 0.085) / 0.018) ** 2)
            r = ring * smooth(0.55, 0.85, np.sin((u[m] + v[m] * 0) * TAU / studs) * 0.5 + 0.5) * smooth(0.55, 0.85, np.sin(v[m] * TAU / studs) * 0.5 + 0.5 + (ring < 0) * 1)
            rivet[m] = np.maximum(rivet[m], r)
            h[m] += 0.010 * r
    fu, fv = flat_axes(p, N)
    if armoured:
        lay_out(cls == SHELL, fu, fv, 1.55, 0.95, 3, 0.035, 0.020, 0.16, 0.006)
        lay_out(cls == RIB, fu, fv, 2.3, 1.3, 5, 0.028, 0.014)
        lay_out(cls == GREEBLE, fu, fv, 0.42, 0.30, 9, 0.020, 0.012)
        lay_out(cls == FIN, fu, fv, 1.2, 0.8, 7, 0.022, 0.012)
        lay_out(cls == NOZZLE, np.arctan2(p[:, 1] % 3.5 - 0.25 * 0, p[:, 0]) * 2, p[:, 2], 0.6, 0.45, 2, 0.02, 0.01)
        m = cls == TILE
        h[m] += 0.018 * fbm(p[m] * 5, 4, 12) + 0.006 * noise(p[m] * 30, 6)
        k = fbm(p[m] * 1.3 + 40, 3, 77)
        crack = np.exp(-((k - 0.5) / 0.006) ** 2)
        line[m] = np.maximum(line[m], crack * 0.8)
        h[m] -= 0.02 * crack
    else:
        z, a = uv[:, 0], uv[:, 1]
        m = np.isin(cls, (SHELL, KEEL)) & (np.abs(p[:, 0]) < 4.4)
        lay_out(m, z, a, 2.6, TAU / 18, 3, 0.022, 0.012, 0.0, 0.003)
        # finer hatches inside some plates
        k, l, _ = panels(z, a, 0.86, TAU / 54, 11, width=0.014)
        some = m & (noise(np.stack([np.floor(z / 2.6), np.floor(a / (TAU / 18)), a * 0], 1) * 5.1 + 0.3, 21) > 0.68)
        line[some] = np.maximum(line[some], l[some] * 0.7)
        h[some] -= 0.007 * l[some]
        w = np.isin(cls, (SHELL, KEEL)) & (np.abs(p[:, 0]) >= 4.4)
        lay_out(w, p[:, 0], p[:, 2], 1.3, 1.9, 6, 0.022, 0.010)
        lay_out(cls == POD, p[:, 2], np.arctan2(p[:, 1] + 0.2, np.abs(p[:, 0]) - 9.4), 1.7, TAU / 6, 8, 0.02, 0.008)
        lay_out(cls == GREEBLE, fu, fv, 0.45, 0.28, 9, 0.018, 0.010)
    lay_out(cls == BAYWALL, p[:, 2], np.where(np.abs(N[:, 1]) > 0.7, p[:, 0], p[:, 1]), 1.62 if not armoured else 1.25, 1.05, 4, 0.03, 0.015, 0.0, 0.004)
    lay_out(cls == DECK, p[:, 2], p[:, 0], 1.2, 0.9, 13, 0.025, 0.012)
    d = cls == DECK
    h[d] += 0.004 * (np.sin(p[d][:, 0] * 48) * np.sin(p[d][:, 2] * 48) > 0.35)
    return pick, line, rivet, h


def build(ship):
    fresh()
    s = ship()
    whole, names = assemble(s.parts)
    count = len(whole.data.polygons), sum(len(f) - 2 for _, _, p in s.lights for f in p.f)
    log(f'{s.name}: {count[0]} + {count[1]} triangles of lights')
    small = {SHELL: 1.0, KEEL: 1.0, TIP: 1.0, BAYWALL: 0.85, DECK: 0.85,      # classes that share a skin must share a scale
              DARK: 0.5, GLASS: 0.6, RIM: 0.7, NOZZLE: 0.8, FRAME: 0.7, RIB: 0.8, FIN: 0.7, TILE: 1.15, POD: 1.0, GREEBLE: 0.8}
    unwrap(whole, margin=0.0016, weight=small, angle=55)
    maps = bake_maps(whole, SIZE, samples=64, bevel=0.045, reach=3.2)
    log(f'{s.name}: painting {maps["mask"].sum()} texels')
    col, rough, metal, bump = surface(s, maps)
    mask = maps['mask']
    textures = dict(colour=save_jpeg(fill(mask, col, 0.5), s.name + '-colour', 80, srgb=True), relief=save_jpeg(fill(mask, bump, (0, 0, 1)) * 0.5 + 0.5, s.name + '-relief', 78),
                    surface=save_jpeg(np.stack([fill(mask, maps['ao'][:, None], 1, 1.0)[..., 0], fill(mask, rough[:, None], 0.5)[..., 0], fill(mask, metal[:, None], 0)[..., 0]], -1), s.name + '-surface', 82, size=1024))
    split(whole, names, material('Hull', textures=textures), s.origins)
    # Lights: one object for each node and material.
    groups = {}
    for node, name, p in s.lights:
        groups.setdefault((node, name), []).append(p)
    for (node, name), parts in groups.items():
        parts = [weld(p) for p in parts]
        start, verts, faces = 0, [], []
        for p in parts:
            verts.append(p.v)
            faces += [[i + start for i in f] for f in p.f]
            start += len(p.v)
        at = np.asarray(s.origins.get(node, (0, 0, 0)), dtype=float)
        o = new_object(f'{node}.{name}', np.vstack(verts) - at, faces)
        o.data.materials.append(bpy.data.materials.get(name) or material(name, linear(LIGHTS[name]), 1.0))
        parent = bpy.data.objects.get(node)
        if parent:
            o.parent = parent
    for name in ('door_l', 'door_r'):                           # back on their hinges
        if name in bpy.data.objects:
            bpy.data.objects[name].location = to_blender(arr(2.76 * (1 if name == 'door_r' else -1), 2.03, -1.75))
    export(os.path.join(ASSETS, s.name + '.glb'))


if __name__ == '__main__':
    for which in sys.argv[1:] or ('arrival', 'horizon'):
        build({'arrival': arrival, 'horizon': horizon}[which])
