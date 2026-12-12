"""Project every posed vertex into the actual four studio cameras.

Run from the repository root with Blender
  blender -b --factory-startup --disable-autoexec --python-exit-code 1 \
    -P test/gauntlet-framing.py
Optional trailing arguments after -- select a subset, for example a g z.
"""
import json
import sys
import tempfile
from pathlib import Path

import bpy
from bpy_extras.object_utils import world_to_camera_view

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools' / 'rig'))
from hand_rig import render_gauntlet_views

slots = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
slots = slots or list('abcdefghijklmnopqrstuvwxyz0123456789')
errors = []


def inspect(slot, folder):
    path = ROOT / 'poses' / slot
    pose = json.loads((path / 'pose.json').read_text())
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = pose['fps']
    bpy.ops.import_scene.gltf(filepath=str(path / 'part.gltf'))
    scene.frame_set(round(sum(pose['hold_range']) / 2))
    meshes = [obj for obj in scene.objects if obj.type == 'MESH']
    hand = [obj for obj in meshes if not obj.name.startswith(('Pedestal_', 'Forearm_'))]
    views = set()

    def check(scene, *_):
        tag = Path(scene.render.filepath).stem.split('_', 1)[1]
        views.add(tag)
        selected = meshes if tag in ('hero_3q', 'opposite_3q') else hand
        points = [world_to_camera_view(scene, scene.camera, obj.matrix_world @ v.co)
                  for obj in selected for v in obj.data.vertices]
        left, right = min(p.x for p in points), max(p.x for p in points)
        bottom, top = min(p.y for p in points), max(p.y for p in points)
        if (min(left, bottom, 1-right, 1-top) < .035 or
                max(top-bottom, right-left) < .56 or min(p.z for p in points) <= 0):
            errors.append((slot, tag, tuple(round(x, 3) for x in (left, bottom, right, top))))

    # The projection uses the same 4:3 aspect ratio as production. A tiny
    # render invokes the camera at each view without writing a full gallery.
    bpy.app.handlers.render_pre.append(check)
    try:
        render_gauntlet_views(folder, pose['letter'], samples=1, view_res=(64, 48))
    finally:
        bpy.app.handlers.render_pre.remove(check)
    assert views == {'hero_3q', 'front_palm', 'opposite_3q', 'macro_hand'}


with tempfile.TemporaryDirectory() as temp:
    for slot in slots:
        inspect(slot, temp)
assert not errors, f'{len(errors)} cropped or undersized views. First failures {errors[:10]}'
print(f'OK {len(slots)} poses fit all four views')
