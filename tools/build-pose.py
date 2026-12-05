"""
Trusted repository build script for ASL Fingerspelling (pose-set archetype).
Converts a verified pose.json -> part.gltf on the shared sculpted alabaster right-hand rig,
and optionally renders the 4-view Cycles Quality Gauntlet contact sheet views and the
3-camera Rung 3 read-back renders (alabaster + plain skin-tone material swap).

Contributor Python NEVER runs in Blender. Only this trusted repo script executes inside Blender.

Usage:
    blender --background --python tools/build-pose.py -- --pose poses/a/pose.json --out poses/a/part.gltf \
        [--gauntlet-dir renders/contacts/raw_A] \
        [--readback-dir renders/readback] \
        [--samples 36]
"""

import argparse
import json
import os
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(SCRIPT_DIR, "rig"))

from hand_rig import build_pose_scene, render_gauntlet_views, render_readback_cameras


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Build glTF and Cycles renders from a pose.json")
    parser.add_argument("--pose", required=True, help="Path to pose.json")
    parser.add_argument("--out", required=True, help="Output part.gltf path")
    parser.add_argument("--gauntlet-dir", default=None, help="Optional dir for 4-view Gauntlet PNGs")
    parser.add_argument("--readback-dir", default=None, help="Optional dir for 3-cam read-back PNGs (both alabaster & skin)")
    parser.add_argument("--samples", type=int, default=36, help="Cycles samples for Gauntlet renders")
    parser.add_argument("--readback-samples", type=int, default=24, help="Cycles samples for read-back renders")
    args = parser.parse_args(argv)

    with open(args.pose, "r", encoding="utf-8") as f:
        pose_doc = json.load(f)
    letter = pose_doc["letter"]

    # 1. Build alabaster museum scene & export embedded glTF 2.0
    _, _, apex = build_pose_scene(pose_doc, out_gltf=args.out, material_mode="alabaster")
    print(f"BUILT glTF {args.out} (letter={letter}, apex_frame={apex})")

    # 2. Optional 4-view Quality Gauntlet views (alabaster museum studio)
    if args.gauntlet_dir:
        views = render_gauntlet_views(args.gauntlet_dir, letter, samples=args.samples, view_res=(800, 600))
        print(f"RENDERED {len(views)} Gauntlet views into {args.gauntlet_dir}")

    # 3. Optional 3-camera Rung 3 read-back views in BOTH alabaster and plain skin-tone
    if args.readback_dir:
        build_pose_scene(pose_doc, out_gltf=None, material_mode="alabaster")
        alab_paths = render_readback_cameras(
            args.readback_dir, letter, material_mode="alabaster",
            samples=args.readback_samples, res=(768, 768),
        )
        print(f"RENDERED alabaster read-back: {list(alab_paths.values())}")

        build_pose_scene(pose_doc, out_gltf=None, material_mode="skin")
        skin_paths = render_readback_cameras(
            args.readback_dir, letter, material_mode="skin",
            samples=args.readback_samples, res=(768, 768),
        )
        print(f"RENDERED skin-tone read-back: {list(skin_paths.values())}")


if __name__ == "__main__":
    main()
