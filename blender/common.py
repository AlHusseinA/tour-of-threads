"""Shared tools for building the Tour of Threads assets.

Everything is described in the app's own space (x to the side, y up, z forward, metres for the rider and
scene units for the ships) as plain numpy arrays. Blender turns those arrays into meshes, simplifies and
unwraps them, and bakes occlusion, rounded edges and surface position with Cycles. The colour, relief and
roughness textures are then painted per texel from the baked positions, so detail stays crisp.
"""
import math
import os
import sys
import time

import bmesh
import bpy
import numpy as np
from PIL import Image


HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.join(os.path.dirname(HERE), 'app', 'assets')
TMP = os.environ.get('TOT_TMP', '/tmp/tot-build')
TAU = math.tau

for folder in (ASSETS, TMP):
    os.makedirs(folder, exist_ok=True)


def log(*words):
    print(f'[{time.strftime("%H:%M:%S")}]', *words, flush=True)


def arr(*v):
    return np.array(v, dtype=np.float64)


def lerp(a, b, t):
    return a + (b - a) * t


def smooth(a, b, v):
    t = np.clip((v - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def linear(hex_colour):
    c = np.array([int(hex_colour[i:i + 2], 16) for i in (1, 3, 5)]) / 255
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def to_srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


# ---------- noise ----------

def _hash(ix, iy, iz, seed):
    h = (ix.astype(np.uint32) * np.uint32(374761393) + iy.astype(np.uint32) * np.uint32(668265263)
         + iz.astype(np.uint32) * np.uint32(2147483647) + np.uint32(seed * 1274126177 & 0xffffffff))
    h = (h ^ (h >> np.uint32(13))) * np.uint32(1274126177)
    return ((h ^ (h >> np.uint32(16))) & np.uint32(0xffffff)).astype(np.float32) / 16777215


def noise(p, seed=0):
    """Smooth value noise in 0..1 at points p (..., 3)."""
    p = np.asarray(p, dtype=np.float32)
    i = np.floor(p).astype(np.int64)
    f = p - i
    f = f * f * f * (f * (f * 6 - 15) + 10)
    out = 0
    for dx in (0, 1):
        wx = f[..., 0] if dx else 1 - f[..., 0]
        for dy in (0, 1):
            wy = f[..., 1] if dy else 1 - f[..., 1]
            for dz in (0, 1):
                wz = f[..., 2] if dz else 1 - f[..., 2]
                out = out + wx * wy * wz * _hash(i[..., 0] + dx, i[..., 1] + dy, i[..., 2] + dz, seed)
    return out


def fbm(p, octaves=4, seed=0):
    total, weight, a = 0, 0, 0.5
    p = np.asarray(p, dtype=np.float32)
    for k in range(octaves):
        total = total + a * noise(p, seed + k * 17)
        weight += a
        a *= 0.5
        p = p * 2.03 + 11.7
    return total / weight


# ---------- parts: small meshes as arrays ----------

class Part:
    """verts (n, 3), faces (lists of indices), and what they are: the node they belong to and a surface class."""

    def __init__(self, verts, faces, cls=0, node='body', uvw=None, normals=None, angle=35):
        self.v = np.asarray(verts, dtype=np.float64).reshape(-1, 3)
        self.f = [list(f) for f in faces]
        self.cls, self.node, self.angle = cls, node, angle
        self.uvw = np.zeros((len(self.v), 2)) if uvw is None else np.asarray(uvw, dtype=np.float64)   # panel coordinates
        self.normals = normals
        self.out = 1                                            # -1 for a surface meant to be seen from inside

    def move(self, x=0, y=0, z=0):
        self.v = self.v + arr(x, y, z)
        return self

    def scale(self, x=1, y=1, z=1):
        self.v = self.v * arr(x, y, z)
        if x * y * z < 0:
            self.f = [f[::-1] for f in self.f]
        return self

    def turn(self, axis, angle, about=(0, 0, 0)):
        self.v = (self.v - arr(*about)) @ rotation(axis, angle).T + arr(*about)
        return self

    def copy(self, **changes):
        p = Part(self.v.copy(), self.f, self.cls, self.node, self.uvw.copy(), self.normals, self.angle)
        p.out = self.out
        for k, v in changes.items():
            setattr(p, k, v)
        return p


def rotation(axis, angle):
    c, s = math.cos(angle), math.sin(angle)
    return {'x': np.array([[1, 0, 0], [0, c, -s], [0, s, c]]), 'y': np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]]),
            'z': np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])}[axis].astype(float)


def grid(rings, closed=True, cap=(False, False), **kw):
    """Skin a run of rings of points; `closed` joins the last point of each ring to the first."""
    rings = np.asarray(rings, dtype=np.float64)
    n, m = rings.shape[:2]
    faces, cols = [], m if closed else m - 1
    for i in range(n - 1):
        for k in range(cols):
            a, b = i * m + k, i * m + (k + 1) % m
            faces.append([a, b, b + m, a + m])
    if cap[0]:
        faces.append(list(range(m))[::-1])
    if cap[1]:
        faces.append([(n - 1) * m + k for k in range(m)])
    uvw = np.stack(np.meshgrid(np.arange(n), np.arange(m), indexing='ij'), -1).reshape(-1, 2)
    kw.setdefault('uvw', uvw)
    return Part(rings.reshape(-1, 3), faces, **kw)


def curve(points, count):
    """Smooth (centripetal Catmull-Rom) resampling of a run of points."""
    p = np.asarray(points, dtype=np.float64)
    if len(p) == 2:
        return lerp(p[0], p[1], np.linspace(0, 1, count)[:, None])
    p = np.vstack([2 * p[0] - p[1], p, 2 * p[-1] - p[-2]])
    t = np.concatenate([[0], np.cumsum(np.maximum(1e-9, np.linalg.norm(np.diff(p, axis=0), axis=1)) ** 0.5)])
    out = []
    for x in np.linspace(t[1], t[-2], count):
        i = int(np.clip(np.searchsorted(t, x, 'right') - 1, 1, len(p) - 3))
        a, b, c, d = p[i - 1:i + 3]
        t0, t1, t2, t3 = t[i - 1:i + 3]
        a1, a2, a3 = lerp(a, b, (x - t0) / (t1 - t0)), lerp(b, c, (x - t1) / (t2 - t1)), lerp(c, d, (x - t2) / (t3 - t2))
        b1, b2 = lerp(a1, a2, (x - t0) / (t2 - t0)), lerp(a2, a3, (x - t1) / (t3 - t1))
        out.append(lerp(b1, b2, (x - t1) / (t2 - t1)))
    return np.array(out)


def sweep(points, radii, sides=8, count=None, up=(0, 0, 1), cap=True, power=2, **kw):
    """A tube along a curve. `radii` is one radius, or (across, along-up) pairs, or a list of either per point."""
    pts = curve(points, count) if count else np.asarray(points, dtype=np.float64)
    n = len(pts)
    r = np.asarray(radii, dtype=np.float64)
    if r.ndim == 0:
        r = np.full((n, 2), float(r))
    elif r.ndim == 1 and len(r) == 2 and n != 2:
        r = np.tile(r, (n, 1))
    else:
        r = np.stack([r, r], 1) if r.ndim == 1 else r
        r = np.stack([np.interp(np.linspace(0, 1, n), np.linspace(0, 1, len(r)), r[:, k]) for k in (0, 1)], 1)
    tan = np.gradient(pts, axis=0)
    tan /= np.linalg.norm(tan, axis=1)[:, None]
    ref = arr(*up)
    a = np.arange(sides) / sides * TAU
    co, si = np.sign(np.cos(a)) * np.abs(np.cos(a)) ** (2 / power), np.sign(np.sin(a)) * np.abs(np.sin(a)) ** (2 / power)
    rings = []
    for i in range(n):
        side = np.cross(ref, tan[i])
        if np.linalg.norm(side) < 1e-3:
            side = np.cross(arr(1, 0, 0) if abs(tan[i][0]) < 0.9 else arr(0, 1, 0), tan[i])
        side /= np.linalg.norm(side)
        lift = np.cross(tan[i], side)
        rings.append(pts[i] + side * (co * r[i, 0])[:, None] + lift * (si * r[i, 1])[:, None])
    return grid(rings, cap=(cap, cap), **kw)


def lathe(profile, sides=24, axis='x', arc=TAU, **kw):
    """Turn a run of (radius, along) pairs about an axis."""
    full = abs(arc - TAU) < 1e-6
    a = np.arange(sides) / sides * TAU if full else np.linspace(0, arc, sides)
    rings = []
    for r, h in profile:
        ring = {'x': (np.full(sides, h), np.cos(a) * r, np.sin(a) * r), 'y': (np.sin(a) * r, np.full(sides, h), np.cos(a) * r),
                'z': (np.cos(a) * r, np.sin(a) * r, np.full(sides, h))}[axis]
        rings.append(np.stack(ring, 1))
    return grid(rings, closed=full, **kw)


def box(w, h, d, x=0, y=0, z=0, bevel=0.0, segments=2, **kw):
    """A box, its edges rounded by Blender's bevel."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    for v in bm.verts:
        v.co = (v.co.x * w, v.co.y * h, v.co.z * d)
    if bevel:
        bmesh.ops.bevel(bm, geom=bm.edges[:], offset=min(bevel, w * 0.45, h * 0.45, d * 0.45), segments=segments, profile=0.5, affect='EDGES')
    bm.verts.ensure_lookup_table()
    part = Part([v.co[:] for v in bm.verts], [[v.index for v in f.verts] for f in bm.faces], **kw)
    bm.free()
    return part.move(x, y, z)


def prism(outline, depth, bevel=0.0, segments=2, **kw):
    """Extrude an outline in the x-y plane along z, centred, with rounded edges."""
    bm = bmesh.new()
    n = len(outline)
    low = [bm.verts.new((x, y, -depth / 2)) for x, y in outline]
    high = [bm.verts.new((x, y, depth / 2)) for x, y in outline]
    bm.faces.new(low[::-1])
    bm.faces.new(high)
    for i in range(n):
        bm.faces.new((low[i], low[(i + 1) % n], high[(i + 1) % n], high[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    if bevel:
        bmesh.ops.bevel(bm, geom=bm.edges[:], offset=bevel, segments=segments, profile=0.5, affect='EDGES')
    bm.verts.ensure_lookup_table()
    bm.verts.index_update()
    part = Part([v.co[:] for v in bm.verts], [[v.index for v in f.verts] for f in bm.faces], **kw)
    bm.free()
    return part


def torus(big, small, sides=48, tube=10, axis='z', squash=(1, 1), **kw):
    return lathe([(big + math.cos(a) * small * squash[0], math.sin(a) * small * squash[1]) for a in np.linspace(0, TAU, tube + 1)], sides, axis, **kw)


# ---------- signed distance shapes ----------

class Shape:
    """A blend of simple solids. Each entry: distance function, bounding box, blend width, and whether it cuts."""

    def __init__(self):
        self.items = []

    def add(self, fn, low, high, blend, cut=False):
        self.items.append((fn, np.minimum(low, high), np.maximum(low, high), blend, cut))
        return self

    def cone(self, a, b, ra, rb, blend=0.02, cut=False, flat=1.0):
        """Rounded cone from a to b. `flat` narrows it across x."""
        a, b, ab = arr(*a), arr(*b), arr(*b) - arr(*a)
        big = max(ra, rb)

        def fn(p):
            q = p - a
            t = np.clip((q @ ab) / (ab @ ab), 0, 1)
            e = q - t[..., None] * ab
            e[..., 0] /= flat
            return (np.sqrt((e ** 2).sum(-1)) - (ra + (rb - ra) * t)) * min(1, flat)
        return self.add(fn, np.minimum(a, b) - big, np.maximum(a, b) + big, blend, cut)

    def ball(self, c, r, blend=0.02, cut=False, turn=None):
        """Ellipsoid with radii r, optionally turned by a rotation matrix."""
        c, r = arr(*c), arr(*(r if np.ndim(r) else (r, r, r)))
        m = np.eye(3) if turn is None else turn

        def fn(p):
            q = (p - c) @ m
            k0 = np.sqrt(((q / r) ** 2).sum(-1))
            k1 = np.sqrt(((q / r ** 2) ** 2).sum(-1))
            return k0 * (k0 - 1) / np.maximum(k1, 1e-6)
        reach = np.abs(m) @ r
        return self.add(fn, c - reach, c + reach, blend, cut)

    def spine(self, rows, blend=0.02, power=2.0):
        """Elliptical sections [y, z, half-width, half-depth] along a path in the y-z plane."""
        rows = np.asarray(rows, dtype=np.float64)
        fine = curve(np.column_stack([rows, rows[:, :1] * 0])[:, [0, 1, 2]], 40)
        depth = np.interp(np.linspace(0, 1, 40), np.linspace(0, 1, len(rows)), rows[:, 3])
        c, rx = fine[:, :2], fine[:, 2]

        def fn(p):
            best, out = None, None
            for i in range(len(c) - 1):
                ab = c[i + 1] - c[i]
                q = p[..., 1:] - c[i]
                t = np.clip((q @ ab) / (ab @ ab), 0, 1)
                e = q - t[..., None] * ab
                off = (e ** 2).sum(-1)
                w, d = lerp(rx[i], rx[i + 1], t), lerp(depth[i], depth[i + 1], t)
                k = (np.abs(p[..., 0] / w) ** power + (np.sqrt(off) / d) ** power) ** (1 / power)
                here = (k - 1) * np.minimum(w, d)
                if best is None:
                    best, out = off, here
                else:
                    near = off < best
                    out = np.where(near, here, out)
                    best = np.where(near, off, best)
            return out
        big = max(rx.max(), depth.max())
        return self.add(fn, arr(-big, c[:, 0].min() - big, c[:, 1].min() - big), arr(big, c[:, 0].max() + big, c[:, 1].max() + big), blend)

    def __call__(self, p, far=0.2):
        p = np.asarray(p, dtype=np.float64)
        shape = p.shape[:-1]
        flat = p.reshape(-1, 3)
        d = np.full(len(flat), far)
        for fn, low, high, blend, cut in self.items:
            reach = blend * 1.5 + 0.03
            near = np.all((flat > low - reach) & (flat < high + reach), axis=1)
            if not near.any():
                continue
            e, was = fn(flat[near]), d[near]
            if cut:
                h = np.clip(0.5 - 0.5 * (was + e) / blend, 0, 1)
                d[near] = was * (1 - h) - e * h + blend * h * (1 - h)
            else:
                h = np.clip(0.5 + 0.5 * (was - e) / blend, 0, 1)
                d[near] = was * (1 - h) + e * h - blend * h * (1 - h)
        return d.reshape(shape)

    def bounds(self, pad=0.02):
        solid = [i for i in self.items if not i[4]]
        return np.min([i[1] for i in solid], axis=0) - pad, np.max([i[2] for i in solid], axis=0) + pad


def solidify(shape, low, high, step):
    """Mesh the zero surface of a distance function."""
    from skimage.measure import marching_cubes
    axes = [np.arange(l, h + step, step) for l, h in zip(low, high)]
    field = np.empty([len(a) for a in axes], dtype=np.float32)
    yz = np.stack(np.meshgrid(axes[1], axes[2], indexing='ij'), -1)
    for i in range(0, len(axes[0]), 8):
        xs = axes[0][i:i + 8]
        p = np.empty((len(xs), *yz.shape[:2], 3))
        p[..., 0] = xs[:, None, None]
        p[..., 1:] = yz
        field[i:i + 8] = shape(p)
    v, f, _, _ = marching_cubes(field, 0.0, spacing=(step,) * 3)
    return v + arr(*low), f


def gradient(shape, p, e=0.0015):
    g = np.stack([shape(p + arr(*[e if k == j else 0 for k in range(3)])) - shape(p - arr(*[e if k == j else 0 for k in range(3)])) for j in range(3)], -1)
    return g / np.maximum(np.linalg.norm(g, axis=-1, keepdims=True), 1e-9)


# ---------- Blender ----------

def fresh():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine = 'CYCLES'
    s.cycles.device = 'CPU'
    s.cycles.use_denoising = False
    s.render.threads_mode = 'AUTO'
    s.view_settings.view_transform = 'Raw'
    s.render.bake.margin = 0
    return s


def to_blender(v):
    return np.stack([v[..., 0], -v[..., 2], v[..., 1]], -1)


def from_blender(v):
    return np.stack([v[..., 0], v[..., 2], -v[..., 1]], -1)


def weld(p):
    """Join points of a part that share a place, and drop faces that collapse, so that shading runs across seams."""
    _, first, back = np.unique(np.round(p.v, 6), axis=0, return_index=True, return_inverse=True)
    back = back.ravel()
    p.v, p.uvw = p.v[first], p.uvw[first]
    if p.normals is not None:
        p.normals = p.normals[first]
    if np.ndim(p.cls):
        p.cls = np.asarray(p.cls)[first]
    if hasattr(p, 'rig'):
        p.rig = p.rig[first]
    faces, seen = [], set()
    for f in p.f:
        g = [int(back[i]) for i in f]
        g = [a for i, a in enumerate(g) if a != g[i - 1]]
        key = frozenset(g)
        if len(key) > 2 and len(key) == len(g) and key not in seen:
            seen.add(key)
            faces.append(g)
    p.f = faces
    if p.normals is None and faces:                             # turn it the right way out, judged by the volume it encloses
        c, volume = p.v.mean(0), 0.0
        for f in faces:
            q = p.v[f] - c
            for i in range(1, len(f) - 1):
                volume += q[0] @ np.cross(q[i], q[i + 1])
        if volume * p.out < 0:
            p.f = [f[::-1] for f in faces]
    return p


def new_object(name, verts, faces):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(to_blender(np.asarray(verts)).tolist(), [], [list(map(int, f)) for f in faces])
    mesh.validate()
    mesh.update()
    o = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(o)
    return o


def arrays(o):
    """Vertices (app space) and triangles of an object with its modifiers applied."""
    e = o.evaluated_get(bpy.context.evaluated_depsgraph_get())
    m = e.to_mesh()
    m.calc_loop_triangles()
    v = np.empty(len(m.vertices) * 3)
    m.vertices.foreach_get('co', v)
    f = np.empty(len(m.loop_triangles) * 3, dtype=np.int32)
    m.loop_triangles.foreach_get('vertices', f)
    e.to_mesh_clear()
    return from_blender(v.reshape(-1, 3)), f.reshape(-1, 3)


def simplify(v, f, triangles, relax=2):
    """Smooth away the voxel grid a little, then let Blender collapse edges to the wanted count."""
    o = new_object('simplify', v, f)
    if relax:
        m = o.modifiers.new('relax', 'CORRECTIVE_SMOOTH' if False else 'SMOOTH')
        m.factor, m.iterations = 0.5, relax
    d = o.modifiers.new('decimate', 'DECIMATE')
    d.ratio = min(1, triangles / len(f))
    out = arrays(o)
    bpy.data.objects.remove(o)
    return out


def assemble(parts):
    """Join parts into one triangulated object. Returns it with per-face node and per-vertex class arrays."""
    verts, faces, cls, uvw, node, base, custom, has = [], [], [], [], [], 0, [], []
    for p in parts:
        weld(p)
        verts.append(p.v)
        faces += [[i + base for i in f] for f in p.f]
        cls.append(np.broadcast_to(np.asarray(p.cls, dtype=float), (len(p.v),)))
        uvw.append(p.uvw)
        node += [p.node] * len(p.f)
        base += len(p.v)
    o = new_object('all', np.vstack(verts), faces)
    mesh = o.data
    assert len(mesh.polygons) == len(node), 'Blender dropped some faces'
    names = sorted(set(node))
    a = mesh.attributes.new('node', 'INT', 'FACE')
    a.data.foreach_set('value', [names.index(n) for n in node])
    a = mesh.attributes.new('cls', 'FLOAT', 'POINT')
    a.data.foreach_set('value', np.concatenate(cls))
    a = mesh.attributes.new('panel', 'FLOAT2', 'POINT')
    a.data.foreach_set('vector', np.vstack(uvw).ravel())
    # Smooth shading, broken where a part says its edges are sharp.
    mesh.polygons.foreach_set('use_smooth', [True] * len(mesh.polygons))
    limit = np.concatenate([np.full(len(p.v), p.angle, dtype=float) for p in parts])
    bm = bmesh.new()
    bm.from_mesh(mesh)
    for e in bm.edges:
        e.smooth = len(e.link_faces) == 2 and e.calc_face_angle(0) < math.radians(limit[e.verts[0].index])
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.to_mesh(mesh)
    bm.free()
    if any(p.normals is not None for p in parts):               # exact normals where a part brings its own
        n = np.zeros((len(mesh.vertices), 3))
        start = 0
        for p in parts:
            if p.normals is not None:
                n[start:start + len(p.v)] = to_blender(p.normals)
            start += len(p.v)
        mesh.normals_split_custom_set_from_vertices(n.tolist())
    return o, names


def unwrap(o, margin=0.0015, angle=60, weight=None):
    """Unfold everything into one square. `weight` gives some surface classes more room than others."""
    bpy.ops.object.select_all(action='DESELECT')
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    o.data.uv_layers.new(name='uv')
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(angle), island_margin=margin, area_weight=0.0, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode='OBJECT')
    if not weight:
        return
    mesh = o.data
    cls, at, uv = np.empty(len(mesh.vertices), dtype=np.float32), np.empty(len(mesh.loops), dtype=np.int32), np.empty(len(mesh.loops) * 2, dtype=np.float32)
    mesh.attributes['cls'].data.foreach_get('value', cls)
    mesh.loops.foreach_get('vertex_index', at)
    layer = mesh.uv_layers['uv'].data
    layer.foreach_get('uv', uv)
    k = np.ones(64, dtype=np.float32)
    for c, w in weight.items():
        k[c] = w
    layer.foreach_set('uv', (uv.reshape(-1, 2) * k[np.round(cls).astype(int)][at][:, None]).ravel())
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.pack_islands(rotate=True, scale=True, margin_method='FRACTION', margin=margin, shape_method='CONCAVE')
    bpy.ops.object.mode_set(mode='OBJECT')


def bake_maps(o, size, samples=48, bevel=0.0, reach=2.0):
    """Bake what painting needs: position, normal, tangent, class, panel coordinates, occlusion and rounded edges."""
    s, mesh = bpy.context.scene, o.data
    mesh.calc_tangents(uvmap='uv')
    n = len(mesh.loops)
    t, sign = np.empty(n * 3), np.empty(n)
    mesh.loops.foreach_get('tangent', t)
    mesh.loops.foreach_get('bitangent_sign', sign)
    for name, data in (('tan', t.reshape(-1, 3)), ('sgn', np.stack([sign] * 3, 1))):
        a = mesh.attributes.new(name, 'FLOAT_VECTOR', 'CORNER')
        a.data.foreach_set('vector', data.ravel())
    mat = bpy.data.materials.new('bake')
    mat.use_nodes = True
    mesh.materials.clear()
    mesh.materials.append(mat)
    tree = mat.node_tree
    nodes, links = tree.nodes, tree.links
    nodes.clear()
    out, emit, image = nodes.new('ShaderNodeOutputMaterial'), nodes.new('ShaderNodeEmission'), nodes.new('ShaderNodeTexImage')
    links.new(emit.outputs[0], out.inputs[0])
    nodes.active = image
    geometry = nodes.new('ShaderNodeNewGeometry')
    maps = {}

    def take(name, kind, count):
        img = bpy.data.images.new(name, size, size, alpha=True, float_buffer=True)
        img.generated_color = (0, 0, 0, 0)
        img.colorspace_settings.name = 'Non-Color'
        image.image = img
        s.cycles.samples = count
        bpy.ops.object.bake(type=kind, use_clear=True)
        px = np.empty(size * size * 4, dtype=np.float32)
        img.pixels.foreach_get(px)
        bpy.data.images.remove(img)
        maps[name] = px.reshape(size, size, 4)[::-1]            # top row first

    def attribute(name):
        a = nodes.new('ShaderNodeAttribute')
        a.attribute_name = name
        return a

    began = time.time()
    links.new(geometry.outputs['Position'], emit.inputs[0])
    take('position', 'EMIT', 1)
    links.new(geometry.outputs['Normal'], emit.inputs[0])
    take('normal', 'EMIT', 1)
    for name in ('tan', 'sgn', 'cls', 'panel'):
        links.new(attribute(name).outputs['Vector' if name != 'cls' else 'Fac'], emit.inputs[0])
        take(name, 'EMIT', 1)
    if bevel:
        node = nodes.new('ShaderNodeBevel')
        node.samples = 6
        node.inputs['Radius'].default_value = bevel
        links.new(node.outputs[0], emit.inputs[0])
        take('bevel', 'EMIT', 24)
    s.world = s.world or bpy.data.worlds.new('w')
    s.world.light_settings.distance = reach
    diffuse = nodes.new('ShaderNodeBsdfDiffuse')
    links.new(diffuse.outputs[0], out.inputs[0])
    take('ao', 'AO', samples)
    log(f'baked {size}px in {time.time() - began:.0f} s')
    hit = maps['position'][..., 3] > 0.5
    result = {'mask': hit}
    for k, m in maps.items():
        m = m[hit][:, :3]
        result[k] = from_blender(m) if k in ('position', 'normal', 'tan', 'bevel') else m[:, 0] if k in ('ao', 'cls', 'sgn') else m[:, :2]
    for k in ('normal', 'tan', 'bevel'):
        if k in result:
            result[k] = result[k] / np.maximum(np.linalg.norm(result[k], axis=1, keepdims=True), 1e-6)
    return result


def tangent_normals(maps, wanted):
    """Express object-space normals in the texture's own frame."""
    n, t = maps['normal'], maps['tan']
    b = np.cross(n, t) * np.sign(maps['sgn'])[:, None]
    out = np.stack([(wanted * t).sum(1), (wanted * b).sum(1), (wanted * n).sum(1)], 1)
    out[:, 2] = np.maximum(out[:, 2], 0.05)
    return out / np.linalg.norm(out, axis=1, keepdims=True)


def fill(mask, values, base, blur=0):
    """Put per-texel values back in an image and bleed them over the gaps between islands."""
    from scipy import ndimage
    size = mask.shape[0]
    img = np.empty((size, size, values.shape[1]), dtype=np.float32)
    img[:] = base
    img[mask] = values
    near = ndimage.distance_transform_edt(~mask, return_distances=False, return_indices=True)
    img = img[near[0], near[1]]
    if blur:
        img = np.stack([ndimage.gaussian_filter(img[..., k], blur) for k in range(img.shape[2])], -1)
    return img


def save_jpeg(img, name, quality=88, srgb=False, size=None):
    path = os.path.join(TMP, name + '.jpg')
    data = np.clip((to_srgb(img) if srgb else img) * 255 + 0.5, 0, 255).astype(np.uint8)
    picture = Image.fromarray(data)
    if size and size != picture.width:
        picture = picture.resize((size, size), Image.LANCZOS)
    picture.save(path, quality=quality, subsampling=0 if quality > 90 else 2, optimize=True)
    return path


def material(name, colour=(0.8, 0.8, 0.8), emission=0.0, textures=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.use_backface_culling = False
    nodes, links = m.node_tree.nodes, m.node_tree.links
    b = next(n for n in nodes if n.type == 'BSDF_PRINCIPLED')
    b.inputs['Base Color'].default_value = (*colour, 1)
    b.inputs['Roughness'].default_value = 0.6
    if emission:
        b.inputs['Emission Color'].default_value = (*colour, 1)
        b.inputs['Emission Strength'].default_value = emission
    if textures:
        def image(path, data):
            n = nodes.new('ShaderNodeTexImage')
            n.image = bpy.data.images.load(path)
            n.image.colorspace_settings.name = 'Non-Color' if data else 'sRGB'
            return n
        links.new(image(textures['colour'], False).outputs[0], b.inputs['Base Color'])
        bump = nodes.new('ShaderNodeNormalMap')
        links.new(image(textures['relief'], True).outputs[0], bump.inputs['Color'])
        links.new(bump.outputs[0], b.inputs['Normal'])
        split = nodes.new('ShaderNodeSeparateColor')
        links.new(image(textures['surface'], True).outputs[0], split.inputs[0])
        links.new(split.outputs[1], b.inputs['Roughness'])
        links.new(split.outputs[2], b.inputs['Metallic'])
    return m


def pack(path):
    """Rewrite a .glb with smaller numbers: 16-bit normals and texture coordinates, 8-bit rig values (KHR_mesh_quantization,
    which every loader reads without extra code). Parts that only shine keep nothing but their shape."""
    import json
    import struct
    raw = open(path, 'rb').read()
    head = struct.unpack('<I', raw[12:16])[0]
    j, data = json.loads(raw[20:20 + head]), raw[28 + head:]
    kind = {5126: '<f4', 5125: '<u4', 5123: '<u2', 5121: 'u1'}
    width = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}

    def read(i):
        a = j['accessors'][i]
        v = j['bufferViews'][a['bufferView']]
        return np.frombuffer(data, kind[a['componentType']], a['count'] * width[a['type']], v.get('byteOffset', 0) + a.get('byteOffset', 0)).reshape(a['count'], -1)
    out, views, accessors = bytearray(), [], []

    def put(blob, target=None):
        while len(out) % 4:
            out.append(0)
        views.append({'buffer': 0, 'byteOffset': len(out), 'byteLength': len(blob), **({'target': target} if target else {})})
        out.extend(blob)
        return len(views) - 1

    def number(values, code, target, normalized=False, limits=False):
        stride = values.shape[1] * values.itemsize
        if stride % 4 and target == 34962:
            values = np.pad(values, ((0, 0), (0, (4 - stride % 4) // values.itemsize)))
        true = {1: 'SCALAR', 2: 'VEC2', 3: 'VEC3', 4: 'VEC4'}[stride // values.itemsize]
        view = put(values.tobytes(), target)
        if target == 34962:
            views[view]['byteStride'] = values.shape[1] * values.itemsize
        accessors.append({'bufferView': view, 'componentType': code, 'count': len(values), 'type': true, **({'normalized': True} if normalized else {}),
                          **({'min': values.min(0).tolist(), 'max': values.max(0).tolist()} if limits else {})})
        return len(accessors) - 1
    for m in j['meshes']:
        for p in m['primitives']:
            a, new = p['attributes'], {}
            plain = 'pbrMetallicRoughness' in j['materials'][p['material']] and 'baseColorTexture' not in j['materials'][p['material']]['pbrMetallicRoughness']
            new['POSITION'] = number(read(a['POSITION']).astype('<f4'), 5126, 34962, limits=True)
            if not plain:
                new['NORMAL'] = number(np.round(read(a['NORMAL']) * 32767).astype('<i2'), 5122, 34962, True)
                new['TEXCOORD_0'] = number(np.round(np.clip(read(a['TEXCOORD_0']), 0, 1) * 65535).astype('<u2'), 5123, 34962, True)
            if '_RIG' in a:                                     # bone, bone, weight of the second in 255ths, glow
                new['_RIG'] = number(np.round(read(a['_RIG']) * arr(1, 1, 255, 1)).astype('u1'), 5121, 34962)
            index = read(p['indices'])
            small = len(read(a['POSITION'])) < 65535
            p['attributes'], p['indices'] = new, number(index.astype('<u2' if small else '<u4'), 5123 if small else 5125, 34963)
    for i in j.get('images', []):
        v = j['bufferViews'][i['bufferView']]
        i['bufferView'] = put(data[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']])
    j['bufferViews'], j['accessors'], j['buffers'] = views, accessors, [{'byteLength': len(out)}]
    j['extensionsUsed'] = sorted({*j.get('extensionsUsed', []), 'KHR_mesh_quantization'})
    j['extensionsRequired'] = ['KHR_mesh_quantization']
    text = json.dumps(j, separators=(',', ':')).encode()
    text += b' ' * (-len(text) % 4)
    out += b'\0' * (-len(out) % 4)
    with open(path, 'wb') as f:
        f.write(struct.pack('<4sII', b'glTF', 2, 28 + len(text) + len(out)) + struct.pack('<I4s', len(text), b'JSON') + text + struct.pack('<I4s', len(out), b'BIN\0') + out)


def export(path):
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_apply=False, export_yup=True, export_texcoords=True,
                              export_normals=True, export_tangents=False, export_materials='EXPORT', export_attributes=True, export_animations=False,
                              export_skins=False, export_morph=False, export_extras=True, export_image_format='AUTO', export_draco_mesh_compression_enable=False,
                              export_vertex_color='NONE')
    pack(path)
    log(os.path.basename(path), f'{os.path.getsize(path) / 1e6:.2f} MB')
