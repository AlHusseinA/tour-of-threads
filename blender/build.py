"""Rebuild every asset in app/assets/ from nothing: python3 blender/build.py [rider] [arrival] [horizon] [skies]

Needs Python 3.13 with bpy 5.x, numpy, scipy, scikit-image and Pillow. About half an hour on two CPU cores; the four
panoramas take most of it (SKY_WIDTH=1024 gives a quick look). Working files go to /tmp/tot-build (set TOT_TMP to move them).
"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
STEPS = {'rider': ['rider.py'], 'arrival': ['ships.py', 'arrival'], 'horizon': ['ships.py', 'horizon'], 'skies': ['skies.py']}

for name in sys.argv[1:] or STEPS:
    if name not in STEPS:
        sys.exit(f'Unknown asset "{name}". Choose from: {", ".join(STEPS)}')
    script, *rest = STEPS[name]
    subprocess.run([sys.executable, os.path.join(HERE, script), *rest], check=True)     # a fresh Blender for each
