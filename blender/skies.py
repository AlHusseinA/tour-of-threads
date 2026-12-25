"""One panorama of deep space for each solar system, rendered by Cycles from sky.osl.

Directions follow the app: u = 0.5 of the picture looks along +x, u = 0.75 along -z, which is where the wide shot looks.
"""
import sys

import bpy
import _cycles  # part of bpy
import numpy as np
from PIL import Image

from common import *



def look(right, up):
    """The direction so many degrees right of and above the middle of the wide shot."""
    yaw, pitch = math.radians(-8), math.radians(23)
    bk = arr(math.sin(yaw) * math.cos(pitch), math.sin(pitch), math.cos(yaw) * math.cos(pitch))
    r = arr(math.cos(yaw), 0, -math.sin(yaw))
    u = np.cross(bk, r)
    d = -bk + r * math.tan(math.radians(right)) + u * math.tan(math.radians(up))
    return d / np.linalg.norm(d)


def tint(hex_colour, gain=1.0):
    return tuple(linear(hex_colour) * gain)


SKIES = [
    dict(Seed=(3.1, 8.4, 1.7), Scale=1.9, Cover=0.0, Dust=1.0, Gain=0.78, Plane=(0.42, 0.85, 0.30), Spread=0.50, Hero=look(-6, 14), HeroSize=0.95,
         Hot=tint('#ffdc9c'), Mid=tint('#e07a2c', 0.75), Cool=tint('#2a63b8', 0.75), Rim=tint('#ffb066', 0.7), Deep=tint('#0c0a1c', 0.55), LightA=look(-20, 13), LightAColour=tint('#ffc070', 1.1),
         LightB=look(48, 4), LightBColour=tint('#7a6cff', 1.0)),
    dict(Seed=(41.3, 2.2, 17.9), Scale=2.0, Cover=-0.01, Dust=1.0, Gain=0.80, Plane=(-0.35, 0.88, 0.25), Spread=0.50, Hero=look(0, 10), HeroSize=0.95,
         Hot=tint('#ffc0b4'), Mid=tint('#d8285a', 0.8), Cool=tint('#2a4fe0', 0.85), Rim=tint('#8fb0ff', 0.7), Deep=tint('#0b0820', 0.55), LightA=look(-22, 12), LightAColour=tint('#ff8a78', 1.0),
         LightB=look(34, 0), LightBColour=tint('#5f8dff', 1.6)),
    dict(Seed=(12.7, 63.1, 5.5), Scale=1.75, Cover=-0.03, Dust=0.9, Gain=0.62, Plane=(0.30, 0.90, -0.20), Spread=0.46, Hero=look(6, 12), HeroSize=0.95,
         Hot=tint('#e2fbff'), Mid=tint('#35b4c4', 0.75), Cool=tint('#4a48c8', 0.8), Rim=tint('#b8f4ff', 0.65), Deep=tint('#060d1e', 0.6), LightA=look(-20, 10), LightAColour=tint('#bfeaff', 1.0),
         LightB=look(44, -4), LightBColour=tint('#7a7cff', 1.2)),
    dict(Seed=(77.4, 19.6, 30.2), Scale=2.1, Cover=0.01, Dust=1.3, Gain=0.80, Plane=(-0.45, 0.80, 0.20), Spread=0.50, Hero=look(-4, 12), HeroSize=0.95,
         Hot=tint('#ffc07a'), Mid=tint('#d02a18', 0.85), Cool=tint('#6a1a6e', 0.9), Rim=tint('#ff7a30', 0.8), Deep=tint('#12060c', 0.6), LightA=look(-20, 13), LightAColour=tint('#ff7a38', 1.2),
         LightB=look(46, 0), LightBColour=tint('#c03a90', 1.1)),
]


def render(i, width=4096):
    s = fresh()
    s.cycles.shading_system = True
    s.cycles.samples = 1
    s.cycles.pixel_filter_type = 'BOX'
    s.cycles.use_denoising, s.cycles.denoiser, s.cycles.denoising_input_passes = True, 'OPENIMAGEDENOISE', 'RGB'      # takes out the grain of the marching
    s.render.resolution_x, s.render.resolution_y = width, width // 2
    s.render.image_settings.file_format = 'OPEN_EXR'
    s.render.image_settings.color_depth = '16'
    oso = os.path.join(TMP, 'sky.oso')
    assert _cycles.osl_compile(os.path.join(HERE, 'sky.osl'), oso), 'sky.osl did not compile'
    w = bpy.data.worlds.new('sky')
    s.world = w
    w.use_nodes = True
    w.cycles.sampling_method = 'NONE'
    tree = w.node_tree
    node = tree.nodes.new('ShaderNodeScript')
    node.mode, node.filepath = 'EXTERNAL', oso
    for name, value in SKIES[i].items():                        # sockets by hand: the pip build cannot read them from the shader
        kind = 'NodeSocketFloat' if np.ndim(value) == 0 else 'NodeSocketColor' if name in ('Hot', 'Mid', 'Cool', 'Rim', 'Deep', 'LightAColour', 'LightBColour') else 'NodeSocketVector'
        socket = node.inputs.new(kind, name)
        socket.default_value = value if np.ndim(value) == 0 else (*value, 1) if kind == 'NodeSocketColor' else tuple(value)
    node.outputs.new('NodeSocketColor', 'C')
    tree.links.new(node.outputs[0], tree.nodes['Background'].inputs[0])
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    cam.data.type, cam.data.panorama_type = 'PANO', 'EQUIRECTANGULAR'
    cam.rotation_euler = (math.pi / 2, 0, 0)
    s.collection.objects.link(cam)
    s.camera = cam
    path = os.path.join(TMP, f'sky-{i}.exr')
    s.render.filepath = path
    began = time.time()
    bpy.ops.render.render(write_still=True)
    log(f'sky {i}: rendered in {time.time() - began:.0f} s')
    finish(i, read(path))


def read(path):
    img = bpy.data.images.load(path)
    px = np.empty(img.size[0] * img.size[1] * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    return px.reshape(img.size[1], img.size[0], 4)[::-1, :, :3].astype(np.float32)


def finish(i, px):
    """Compress the range, scatter faint suns, and hide the steps of 8-bit colour under a little grain."""
    h, w = px.shape[:2]
    rnd = np.random.default_rng(100 + i)
    from scipy import ndimage
    r = w / 4096
    for radius, amount in ((3, 0.5), (26, 0.45)):               # bring out the threads and the edges of the dust
        soft = np.stack([ndimage.gaussian_filter(px[..., k], radius * r, mode=('nearest', 'wrap')) for k in range(3)], -1)
        px = np.maximum(px + (px - soft) * amount, px * 0.35)
    edge = max(4, w // 64)                                      # the denoiser does not know that the sides meet: ease them together
    gap = (px[:, 0] - px[:, -1])[:, None] / 2
    gap = np.stack([ndimage.gaussian_filter1d(gap[..., k], 6 * r, axis=0) for k in range(3)], -1)
    ease = (np.arange(edge) / edge)[None, :, None]
    px[:, :edge] -= gap * (1 - ease)
    px[:, -edge:] += gap * ease
    px = np.maximum(px, 0) / (1 + 1.2 * np.maximum(px, 0).max(-1, keepdims=True))
    n = int(9000 * (w / 4096) ** 2)
    z, a = rnd.uniform(-1, 1, n), rnd.uniform(0, 1, n)
    y, x = (np.arccos(z) / math.pi * h).astype(int).clip(1, h - 2), (a * w).astype(int)
    size = rnd.pareto(2.2, n).clip(0, 9)
    warmth = rnd.uniform(0, 1, (n, 1))
    colour = lerp(arr(0.65, 0.78, 1.0), arr(1.0, 0.80, 0.58), warmth)
    veil = 1 / (1 + 14 * px[y, x].max(-1))
    for dy, dx, k in ((0, 0, 1), (0, 1, 0.28), (0, -1, 0.28), (1, 0, 0.28), (-1, 0, 0.28)):
        np.add.at(px, (y + dy, (x + dx) % w), (colour * (0.020 + 0.05 * size[:, None]) * k * veil[:, None]).astype(np.float32))
    out = to_srgb(px) * 255 + rnd.uniform(-0.75, 0.75, (h, w, 1))
    path = os.path.join(ASSETS, f'sky-{i}.jpg')
    for quality in (90, 86, 82, 78, 72, 66):
        Image.fromarray(np.clip(out + 0.5, 0, 255).astype(np.uint8)).save(path, quality=quality, subsampling=2, optimize=True, progressive=False)
        if os.path.getsize(path) < 1.45e6:
            break
    log(f'sky-{i}.jpg: quality {quality}, {os.path.getsize(path) / 1e6:.2f} MB')


if __name__ == '__main__':
    width = int(os.environ.get('SKY_WIDTH', 4096))
    for which in map(int, sys.argv[1:] or range(4)):
        render(which, width)
