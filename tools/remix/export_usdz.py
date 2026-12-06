#!/usr/bin/env python3
"""
Export a self-contained USDZ from a pose glTF at its held apex frame.

Usage:
    blender -b --factory-startup -noaudio --python tools/remix/export_usdz.py -- \
        poses/a/part.gltf _site/poses/a/part.usdz --pose poses/a/pose.json
"""

import argparse
import json
import os
import sys
import bpy


def resolve_apex_frame(pose_path, explicit_frame):
    if explicit_frame is not None:
        return int(explicit_frame)
    if not pose_path:
        return None
    with open(pose_path, "r", encoding="utf-8") as f:
        doc = json.load(f)
    hold_range = doc.get("hold_range")
    if isinstance(hold_range, list) and len(hold_range) == 2:
        return int(round(0.5 * (hold_range[0] + hold_range[1])))
    return None


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser(description="Export static apex-frame USDZ from animated pose glTF")
    ap.add_argument("src_gltf", help="Input .gltf or .glb path")
    ap.add_argument("dst_usdz", help="Output .usdz path")
    ap.add_argument("--pose", default=None, help="Optional pose.json path to compute apex frame from hold_range")
    ap.add_argument("--frame", type=int, default=None, help="Explicit animation frame to evaluate before USDZ export")
    args = ap.parse_args(argv)

    src = os.path.abspath(args.src_gltf)
    dst = os.path.abspath(args.dst_usdz)
    apex_frame = resolve_apex_frame(args.pose, args.frame)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=src)

    scene = bpy.context.scene
    if apex_frame is not None:
        scene.frame_set(apex_frame)
        bpy.context.view_layer.update()

    os.makedirs(os.path.dirname(dst), exist_ok=True)
    op_props = set(bpy.ops.wm.usd_export.get_rna_type().properties.keys())

    export_kwargs = {
        "filepath": dst,
        "selected_objects_only": False,
        "export_animation": False,
        "convert_orientation": True,
        "export_global_up_selection": "Y",
        "export_global_forward_selection": "NEGATIVE_Z",
        "convert_scene_units": "METERS",
        "export_materials": True,
        "generate_preview_surface": True,
        "overwrite_textures": True,
        "usdz_downscale_size": "KEEP",
        "export_cameras": False,
        "export_lights": False,
    }
    if "export_textures_mode" in op_props:
        export_kwargs["export_textures_mode"] = "NEW"
    elif "export_textures" in op_props:
        export_kwargs["export_textures"] = True

    filtered = {k: v for k, v in export_kwargs.items() if k in op_props}
    bpy.ops.wm.usd_export(**filtered)

    if not os.path.isfile(dst) or os.path.getsize(dst) == 0:
        raise RuntimeError(f"USDZ export failed or produced empty file: {dst}")

    print(f"EXPORTED USDZ {dst} ({os.path.getsize(dst)} bytes, apex_frame={apex_frame})")


if __name__ == "__main__":
    main()
