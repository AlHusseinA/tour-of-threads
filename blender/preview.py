"""Quick Cycles stills of an exported asset: python3 blender/preview.py rider.glb out.jpg "x,y,z>x,y,z>lens" ..."""
import sys

import bpy
from mathutils import Vector
from PIL import Image

from common import *

name, out, *views = sys.argv[1:]
s = fresh()
bpy.ops.import_scene.gltf(filepath=os.path.join(ASSETS, name))
s.view_settings.view_transform = 'AgX'
s.cycles.samples, s.cycles.use_denoising = 24, False
s.render.resolution_x = s.render.resolution_y = 900
w = bpy.data.worlds.new('w')
s.world = w
w.use_nodes = True
w.node_tree.nodes['Background'].inputs[0].default_value = (0.10, 0.11, 0.18, 1)
sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
sun.data.energy, sun.data.angle, sun.rotation_euler = 4, 0.05, (0.8, 0.3, 0.6)
cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
for o in (sun, cam):
    s.collection.objects.link(o)
s.camera = cam
shots = []
for i, v in enumerate(views):
    a, b, lens = v.split('>')
    a, b = (Vector(to_blender(arr(*map(float, q.split(','))))) for q in (a, b))
    cam.location, cam.rotation_euler, cam.data.lens, cam.data.clip_end = a, (b - a).to_track_quat('-Z', 'Y').to_euler(), float(lens), 2000
    s.render.filepath = f'{TMP}/shot{i}.png'
    bpy.ops.render.render(write_still=True)
    shots.append(Image.open(s.render.filepath).convert('RGB'))
sheet = Image.new('RGB', (900 * len(shots), 900))
for i, p in enumerate(shots):
    sheet.paste(p, (i * 900, 0))
sheet.save(out)
