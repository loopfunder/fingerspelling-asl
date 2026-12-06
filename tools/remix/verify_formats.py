#!/usr/bin/env python3
"""
Verify geometric, material, and texture parity between a pose part.gltf (at its
held apex frame) and an exported part.usdz.

Usage:
    blender -b --factory-startup -noaudio --python tools/remix/verify_formats.py -- \
        poses/a/part.gltf _site/poses/a/part.usdz --pose poses/a/pose.json
"""

import argparse
import json
import os
import sys
import bpy
from mathutils import Vector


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


def inspect_scene(filepath, kind, apex_frame=None):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if kind == "gltf":
        bpy.ops.import_scene.gltf(filepath=filepath)
        if apex_frame is not None:
            bpy.context.scene.frame_set(apex_frame)
            bpy.context.view_layer.update()
    elif kind == "usdz":
        bpy.ops.wm.usd_import(filepath=filepath)
    else:
        raise ValueError(f"Unsupported format: {kind}")

    depsgraph = bpy.context.evaluated_depsgraph_get()
    mesh_count = 0
    tri_count = 0
    mat_names = set()
    min_co = [float("inf"), float("inf"), float("inf")]
    max_co = [float("-inf"), float("-inf"), float("-inf")]

    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        mesh_count += 1
        eval_obj = obj.evaluated_get(depsgraph)
        me = eval_obj.to_mesh()
        me.calc_loop_triangles()
        tri_count += len(me.loop_triangles)
        for slot in obj.material_slots:
            if slot.material:
                mat_names.add(slot.material.name)
        mat_world = eval_obj.matrix_world
        for v in me.vertices:
            w = mat_world @ v.co
            for i in range(3):
                if w[i] < min_co[i]:
                    min_co[i] = w[i]
                if w[i] > max_co[i]:
                    max_co[i] = w[i]
        eval_obj.to_mesh_clear()

    if mesh_count == 0 or min_co[0] == float("inf"):
        raise RuntimeError(f"No mesh geometry found in {filepath}")

    imgs = list(bpy.data.images)
    imgs_with_pixels = 0
    for img in imgs:
        w, h = img.size[0], img.size[1]
        if w > 0 and h > 0:
            imgs_with_pixels += 1

    size_m = [round(max_co[i] - min_co[i], 4) for i in range(3)]
    return {
        "meshes": mesh_count,
        "triangles": tri_count,
        "materials": len(mat_names),
        "images": len(imgs),
        "images_with_pixels": imgs_with_pixels,
        "size_m": size_m,
        "min_z": round(min_co[2], 4),
    }


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser(description="Verify glTF apex frame vs USDZ parity")
    ap.add_argument("src_gltf", nargs="?", default=None, help="Input .gltf or .glb path")
    ap.add_argument("src_usdz", nargs="?", default=None, help="Input .usdz path")
    ap.add_argument("--gltf", dest="opt_gltf", default=None, help="Input .gltf or .glb path")
    ap.add_argument("--usdz", dest="opt_usdz", default=None, help="Input .usdz path")
    ap.add_argument("--pose", default=None, help="Optional pose.json path")
    ap.add_argument("--frame", type=int, default=None, help="Optional apex frame override")
    args = ap.parse_args(argv)

    gltf_path = os.path.abspath(args.opt_gltf or args.src_gltf)
    usdz_path = os.path.abspath(args.opt_usdz or args.src_usdz)
    apex_frame = resolve_apex_frame(args.pose, args.frame)

    g_stats = inspect_scene(gltf_path, "gltf", apex_frame=apex_frame)
    u_stats = inspect_scene(usdz_path, "usdz")

    errors = []
    if g_stats["meshes"] != u_stats["meshes"]:
        errors.append(f"mesh count mismatch: gltf={g_stats['meshes']} vs usdz={u_stats['meshes']}")
    if g_stats["triangles"] != u_stats["triangles"]:
        errors.append(f"triangle count mismatch: gltf={g_stats['triangles']} vs usdz={u_stats['triangles']}")
    if g_stats["materials"] != u_stats["materials"]:
        errors.append(f"material count mismatch: gltf={g_stats['materials']} vs usdz={u_stats['materials']}")
    if g_stats["images_with_pixels"] != u_stats["images_with_pixels"]:
        errors.append(f"decoded texture count mismatch: gltf={g_stats['images_with_pixels']} vs usdz={u_stats['images_with_pixels']}")
    for axis, g_dim, u_dim in zip(("x", "y", "z"), g_stats["size_m"], u_stats["size_m"]):
        if abs(g_dim - u_dim) > 0.002:
            errors.append(f"size_m[{axis}] mismatch: gltf={g_dim} vs usdz={u_dim}")
    if abs(u_stats["min_z"] - g_stats["min_z"]) > 0.002:
        errors.append(f"min_z mismatch: gltf={g_stats['min_z']} vs usdz={u_stats['min_z']}")

    report = {"apex_frame": apex_frame, "gltf": g_stats, "usdz": u_stats, "ok": len(errors) == 0, "errors": errors}
    print("VERIFY_JSON:", json.dumps(report))
    if errors:
        raise SystemExit("VERIFY FAILED: " + "; ".join(errors))


if __name__ == "__main__":
    main()
