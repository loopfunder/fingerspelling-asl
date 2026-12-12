"""
Shared museum-grade sculpted alabaster 22-DOF right-hand rig for ASL Fingerspelling
(loopfunder/fingerspelling-asl, pose-set archetype).

Design principles:
- Pose-only contributions: contributors submit pose.json + part.json, NEVER meshes or Python.
- Zero letter-named presets exposed: all joint angles come strictly from pose.json + rig-spec.json.
- Single source of truth: exact anchor coordinates, bone lengths, radii, and thumb CMC coupling
  are loaded from tools/rig/rig-spec.json (shared identically with tools/desk-check/lib/hand-fk.mjs).
- Museum-grade PBR lookdev: warm bisque alabaster porcelain, brushed-bronze articulated knuckles
  & wrist cuff, chamfered dark-slate plinth grounded at Blender Z = 0.0 m (glTF Y = 0.0 m).
- Optional read-back material swap (`material_mode="skin"`) renders plain matte skin-tone geometry
  solely for the Rung 3 hand-landmark detector read-back test.
"""

import base64
import json
import math
import os
import struct
import tempfile
import bmesh
import bpy
import numpy as np
from mathutils import Euler, Vector

RIG_SPEC_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "rig-spec.json")


def load_rig_spec(path=RIG_SPEC_PATH):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


# ---------------------------------------------------------------------------
# Procedural Baked PBR Textures (Pure NumPy -> Packed Compact JPEGs)
# ---------------------------------------------------------------------------

def _value_noise_2d(h, w, grid, seed):
    rng = np.random.default_rng(seed)
    base = rng.random((grid, grid), dtype=np.float32)
    y = np.linspace(0, grid, h, endpoint=False, dtype=np.float32)
    x = np.linspace(0, grid, w, endpoint=False, dtype=np.float32)
    yi = np.floor(y).astype(np.int32)
    xi = np.floor(x).astype(np.int32)
    yf = y - yi
    xf = x - xi
    u = xf * xf * (3.0 - 2.0 * xf)
    v = yf * yf * (3.0 - 2.0 * yf)
    y0, y1 = yi % grid, (yi + 1) % grid
    x0, x1 = xi % grid, (xi + 1) % grid
    n00 = base[np.ix_(y0, x0)]
    n10 = base[np.ix_(y0, x1)]
    n01 = base[np.ix_(y1, x0)]
    n11 = base[np.ix_(y1, x1)]
    nx0 = n00 * (1.0 - u[None, :]) + n10 * u[None, :]
    nx1 = n01 * (1.0 - u[None, :]) + n11 * u[None, :]
    return nx0 * (1.0 - v[:, None]) + nx1 * v[:, None]


def _fbm_2d(size, octaves, seed):
    acc = np.zeros((size, size), dtype=np.float32)
    amp = 0.55
    norm = 0.0
    for idx, grid in enumerate(octaves):
        acc += amp * _value_noise_2d(size, size, grid, seed + idx * 31)
        norm += amp
        amp *= 0.5
    return acc / max(norm, 1e-6)


def _height_to_normal(height_map, strength=1.5):
    gx = np.roll(height_map, -1, axis=1) - np.roll(height_map, 1, axis=1)
    gy = np.roll(height_map, -1, axis=0) - np.roll(height_map, 1, axis=0)
    nx = -gx * strength
    ny = -gy * strength
    nz = np.ones_like(height_map)
    length = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-6
    rgb = np.stack([
        (nx / length) * 0.5 + 0.5,
        (ny / length) * 0.5 + 0.5,
        (nz / length) * 0.5 + 0.5,
    ], axis=-1)
    return np.clip(rgb, 0.0, 1.0)


def _create_packed_jpeg_image(name, rgb_float, colorspace="sRGB", quality=86):
    h, w, _ = rgb_float.shape
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[:, :, :3] = np.clip(rgb_float, 0.0, 1.0)

    img = bpy.data.images.new(name=name, width=w, height=h, alpha=False)
    img.colorspace_settings.name = colorspace
    img.pixels.foreach_set(rgba.ravel())
    img.update()

    with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tf:
        tmp_path = tf.name
    try:
        scene = bpy.context.scene
        prev_fmt = scene.render.image_settings.file_format
        prev_q = scene.render.image_settings.quality
        scene.render.image_settings.file_format = "JPEG"
        scene.render.image_settings.quality = quality
        img.filepath_raw = tmp_path
        img.file_format = "JPEG"
        img.save()
        scene.render.image_settings.file_format = prev_fmt
        scene.render.image_settings.quality = prev_q

        bpy.data.images.remove(img)
        loaded = bpy.data.images.load(tmp_path)
        loaded.name = name
        loaded.colorspace_settings.name = colorspace
        loaded.pack()
        # Keep material map names useful in glTF and stable across builds.
        loaded.filepath_raw = f"//{name}.jpg"
        return loaded
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)


def _set_bsdf_input(bsdf, names, value):
    for n in names:
        if n in bsdf.inputs:
            bsdf.inputs[n].default_value = value
            return


def _build_pbr_material(name, albedo_rgb, rough_gray, normal_rgb, metallic=0.0,
                        coat=0.0, coat_rough=0.22, normal_strength=0.35):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (420, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (100, 0)
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    _set_bsdf_input(bsdf, ["Metallic"], metallic)
    if coat > 0.0:
        _set_bsdf_input(bsdf, ["Coat Weight", "Clearcoat"], coat)
        _set_bsdf_input(bsdf, ["Coat Roughness", "Clearcoat Roughness"], coat_rough)

    if albedo_rgb is not None:
        img_a = _create_packed_jpeg_image(f"{name}_albedo", albedo_rgb, colorspace="sRGB", quality=84)
        tex_a = nt.nodes.new("ShaderNodeTexImage")
        tex_a.image = img_a
        tex_a.location = (-360, 220)
        nt.links.new(tex_a.outputs["Color"], bsdf.inputs["Base Color"])

    if rough_gray is not None:
        rough_rgb = np.stack([rough_gray, rough_gray, rough_gray], axis=-1)
        img_r = _create_packed_jpeg_image(f"{name}_rough", rough_rgb, colorspace="Non-Color", quality=80)
        tex_r = nt.nodes.new("ShaderNodeTexImage")
        tex_r.image = img_r
        tex_r.location = (-360, -40)
        nt.links.new(tex_r.outputs["Color"], bsdf.inputs["Roughness"])

    if normal_rgb is not None:
        img_n = _create_packed_jpeg_image(f"{name}_normal", normal_rgb, colorspace="Non-Color", quality=82)
        tex_n = nt.nodes.new("ShaderNodeTexImage")
        tex_n.image = img_n
        tex_n.location = (-360, -320)
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.location = (-120, -300)
        nmap.inputs["Strength"].default_value = normal_strength
        nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    return mat


def create_materials(tex_size=256, material_mode="alabaster"):
    """Create museum alabaster/bronze/slate PBR materials, or plain matte skin-tone for read-back test."""
    # Slate pedestal (used in both modes)
    fbm_s = _fbm_2d(tex_size, [4, 12, 32, 64], seed=303)
    speck = _value_noise_2d(tex_size, tex_size, 112, seed=307)
    seam = np.exp(-np.square((fbm_s - 0.54) / 0.02)) * np.clip(3 * speck - 1, 0, 1)
    slate_albedo = np.stack([
        0.066 + 0.08 * fbm_s + 0.035 * speck + 0.033 * seam,
        0.085 + 0.10 * fbm_s + 0.036 * speck + 0.039 * seam,
        0.122 + 0.126 * fbm_s + 0.039 * speck + 0.047 * seam,
    ], axis=-1)
    slate_rough = np.clip(0.52 + 0.22 * fbm_s + 0.09 * speck - 0.08 * seam, 0.50, 0.82)
    slate_normal = _height_to_normal(0.7 * fbm_s + 0.3 * speck, strength=2.0)
    mat_slate = _build_pbr_material(
        "SlatePedestal", slate_albedo, slate_rough, slate_normal,
        metallic=0.06, coat=0.0, normal_strength=0.35,
    )

    if material_mode == "skin":
        # Plain matte skin-tone swap strictly for Rung 3 MediaPipe read-back comparison
        fbm_k = _fbm_2d(tex_size, [6, 16, 48], seed=409)
        skin_albedo = np.stack([
            0.76 + 0.05 * fbm_k,
            0.55 + 0.04 * fbm_k,
            0.43 + 0.04 * fbm_k,
        ], axis=-1)
        skin_rough = np.clip(0.56 + 0.08 * fbm_k, 0.48, 0.72)
        skin_normal = _height_to_normal(fbm_k, strength=0.6)
        mat_skin = _build_pbr_material(
            "PlainSkinReadback", skin_albedo, skin_rough, skin_normal,
            metallic=0.0, coat=0.0, normal_strength=0.18,
        )
        # Slightly darker skin crease tone on knuckles so joint silhouette stays continuous for detector
        crease_albedo = np.stack([
            0.70 + 0.04 * fbm_k,
            0.49 + 0.04 * fbm_k,
            0.38 + 0.03 * fbm_k,
        ], axis=-1)
        mat_skin_joint = _build_pbr_material(
            "PlainSkinJointReadback", crease_albedo, skin_rough, skin_normal,
            metallic=0.0, coat=0.0, normal_strength=0.15,
        )
        return {
            "hand": mat_skin,
            "joint": mat_skin_joint,
            "wrist_cuff": mat_skin_joint,
            "bronze_trim": mat_slate,
            "slate": mat_slate,
        }

    # Museum alabaster porcelain: warm bisque ivory-stone ceramic with fine veining & micro-grain
    fbm_a = _fbm_2d(tex_size, [4, 8, 16, 48], seed=101)
    grain_a = _value_noise_2d(tex_size, tex_size, 96, seed=107)
    vein_y = np.linspace(0, 2 * math.pi, tex_size, dtype=np.float32)[:, None]
    vein = 0.5 + 0.5 * np.sin(vein_y * 2.0 + fbm_a * 4.5)
    blend_a = 0.72 * fbm_a + 0.18 * vein + 0.10 * grain_a
    alabaster_albedo = np.stack([
        0.85 + 0.09 * blend_a,
        0.81 + 0.09 * blend_a,
        0.75 + 0.08 * blend_a,
    ], axis=-1)
    alabaster_rough = np.clip(0.34 + 0.14 * (1.0 - fbm_a) + 0.046 * grain_a, 0.28, 0.54)
    alabaster_normal = _height_to_normal(0.6 * fbm_a + 0.4 * grain_a, strength=1.4)
    mat_alabaster = _build_pbr_material(
        "AlabasterPorcelain", alabaster_albedo, alabaster_rough, alabaster_normal,
        metallic=0.0, coat=0.13, coat_rough=0.32, normal_strength=0.26,
    )

    # Brushed architectural bronze joints & inlay rings
    rng = np.random.default_rng(202)
    streak_rows = rng.random((tex_size, 1), dtype=np.float32)
    streaks = np.repeat(streak_rows, tex_size, axis=1)
    fbm_b = _fbm_2d(tex_size, [6, 16, 32], seed=211)
    brushed = 0.62 * streaks + 0.38 * fbm_b
    bronze_albedo = np.stack([
        0.52 + 0.17 * brushed,
        0.343 + 0.138 * brushed,
        0.178 + 0.107 * brushed,
    ], axis=-1)
    bronze_rough = np.clip(0.18 + 0.18 * (1.0 - brushed), 0.18, 0.38)
    bronze_normal = _height_to_normal(brushed, strength=1.8)
    mat_bronze = _build_pbr_material(
        "BrushedBronzeJoint", bronze_albedo, bronze_rough, bronze_normal,
        metallic=0.88, coat=0.08, coat_rough=0.24, normal_strength=0.32,
    )

    return {
        "hand": mat_alabaster,
        "joint": mat_bronze,
        "wrist_cuff": mat_bronze,
        "bronze_trim": mat_bronze,
        "slate": mat_slate,
    }


# ---------------------------------------------------------------------------
# Sculpted Mesh Primitives with Clean UVs & Smooth Shading
# ---------------------------------------------------------------------------

def _assign_cylindrical_uv(bm):
    uv_layer = bm.loops.layers.uv.verify()
    xs = [v.co.x for v in bm.verts] or [0.0]
    ys = [v.co.y for v in bm.verts] or [0.0]
    zs = [v.co.z for v in bm.verts] or [0.0]
    zmin, zmax = min(zs), max(zs)
    zspan = max(zmax - zmin, 1e-4)
    cx = 0.5 * (min(xs) + max(xs))
    cy = 0.5 * (min(ys) + max(ys))
    for face in bm.faces:
        for loop in face.loops:
            co = loop.vert.co
            ang = math.atan2(co.y - cy, co.x - cx)
            u = (ang / (2.0 * math.pi)) + 0.5
            v = (co.z - zmin) / zspan
            loop[uv_layer].uv = (u, v)


def _finalize_mesh_object(name, bm, material, parent=None, location=(0, 0, 0), rotation=(0, 0, 0), smooth=True):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    _assign_cylindrical_uv(bm)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    if smooth:
        mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(material)
    obj.location = location
    obj.rotation_euler = Euler(rotation, "XYZ")
    if parent is not None:
        obj.parent = parent
    return obj


def _make_empty(name, parent=None, location=(0, 0, 0), rotation=(0, 0, 0)):
    obj = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(obj)
    obj.location = location
    obj.rotation_euler = Euler(rotation, "XYZ")
    if parent is not None:
        obj.parent = parent
    return obj


def _make_loft_object(name, rings, material, parent=None, location=(0, 0, 0), segments=24):
    bm = bmesh.new()
    ring_verts = []
    for r in rings:
        z, rx, ry = r[0], r[1], r[2]
        yo = r[3] if len(r) > 3 else 0.0
        xo = r[4] if len(r) > 4 else 0.0
        row = []
        for i in range(segments):
            th = (2.0 * math.pi * i) / segments
            row.append(bm.verts.new((xo + rx * math.cos(th), yo + ry * math.sin(th), z)))
        ring_verts.append(row)

    for r_i in range(len(ring_verts) - 1):
        a, b = ring_verts[r_i], ring_verts[r_i + 1]
        for i in range(segments):
            ni = (i + 1) % segments
            bm.faces.new((a[i], a[ni], b[ni], b[i]))

    # Bottom cap
    r0 = rings[0]
    vc0 = bm.verts.new((r0[4] if len(r0) > 4 else 0.0, r0[3] if len(r0) > 3 else 0.0, r0[0]))
    for i in range(segments):
        ni = (i + 1) % segments
        bm.faces.new((ring_verts[0][ni], ring_verts[0][i], vc0))

    # Top cap
    rt = rings[-1]
    vct = bm.verts.new((rt[4] if len(rt) > 4 else 0.0, rt[3] if len(rt) > 3 else 0.0, rt[0]))
    for i in range(segments):
        ni = (i + 1) % segments
        bm.faces.new((ring_verts[-1][i], ring_verts[-1][ni], vct))

    return _finalize_mesh_object(name, bm, material, parent=parent, location=location, smooth=True)


def _make_sphere_object(name, radius, scale_xyz, material, parent=None, location=(0, 0, 0), segs=18, rings=12):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=radius)
    # Hash iteration otherwise changes sphere index ordering between exports.
    bm.verts.index_update()
    ordered = sorted(bm.faces, key=lambda face: tuple(sorted(v.index for v in face.verts)))
    ranks = {face: i for i, face in enumerate(ordered)}
    bm.faces.sort(key=ranks.get)
    for v in bm.verts:
        v.co.x *= scale_xyz[0]
        v.co.y *= scale_xyz[1]
        v.co.z *= scale_xyz[2]
    return _finalize_mesh_object(name, bm, material, parent=parent, location=location, smooth=True)


def _make_torus_ring(name, major_r, minor_r, material, parent=None, location=(0, 0, 0), rotation=(0, 0, 0), segs_major=28, segs_minor=10):
    bm = bmesh.new()
    rings = []
    for i in range(segs_major):
        phi = (2.0 * math.pi * i) / segs_major
        cp, sp = math.cos(phi), math.sin(phi)
        row = []
        for j in range(segs_minor):
            th = (2.0 * math.pi * j) / segs_minor
            r = major_r + minor_r * math.cos(th)
            row.append(bm.verts.new((r * cp, r * sp, minor_r * math.sin(th))))
        rings.append(row)
    for i in range(segs_major):
        ni = (i + 1) % segs_major
        for j in range(segs_minor):
            nj = (j + 1) % segs_minor
            bm.faces.new((rings[i][j], rings[ni][j], rings[ni][nj], rings[i][nj]))
    return _finalize_mesh_object(name, bm, material, parent=parent, location=location, rotation=rotation, smooth=True)


def _make_phalanx_segment(name, length, r_base, r_tip, material, parent=None, location=(0, 0, 0),
                          segs=16, flatten_y=0.92, is_distal=False):
    """Build a sculpted tapered phalanx extending along +Z from z=0 to z=length."""
    if is_distal:
        rings = [
            (0.0,           r_base * 0.68, r_base * 0.68 * flatten_y),
            (length * 0.08, r_base * 0.96, r_base * 0.96 * flatten_y),
            (length * 0.28, r_base * 1.00, r_base * 0.98 * flatten_y),
            (length * 0.60, 0.50 * r_base + 0.50 * r_tip, (0.50 * r_base + 0.50 * r_tip) * flatten_y),
            (length * 0.82, r_tip * 0.95, r_tip * 0.90 * flatten_y),
            (length * 0.94, r_tip * 0.72, r_tip * 0.66 * flatten_y),
            (length * 1.00, r_tip * 0.25, r_tip * 0.22 * flatten_y),
        ]
    else:
        rings = [
            (0.0,           r_base * 0.68, r_base * 0.68 * flatten_y),
            (length * 0.07, r_base * 0.96, r_base * 0.96 * flatten_y),
            (length * 0.25, r_base * 1.00, r_base * 1.00 * flatten_y),
            (length * 0.55, 0.52 * r_base + 0.48 * r_tip, (0.52 * r_base + 0.48 * r_tip) * flatten_y),
            (length * 0.86, r_tip * 0.98, r_tip * 0.96 * flatten_y),
            (length * 0.96, r_tip * 0.82, r_tip * 0.82 * flatten_y),
            (length * 1.00, r_tip * 0.40, r_tip * 0.40 * flatten_y),
        ]
    return _make_loft_object(name, rings, material, parent=parent, location=location, segments=segs)


# ---------------------------------------------------------------------------
# Sculpted Alabaster Plinth, Forearm, and 22-DOF Articulated Right Hand
# ---------------------------------------------------------------------------

def _engrave_foot(root, bronze, segments):
    """Diamond-cut compass ticks inlaid flush with the tapered stone drum."""
    bm = bmesh.new()
    for i in range(segments):
        angle = math.tau * i / segments
        cos_a, sin_a = math.cos(angle), math.sin(angle)
        height = 0.008 if i % 6 == 0 else (0.005 if i % 3 == 0 else 0.003)
        width = 0.0028 if i % 6 == 0 else 0.0014
        rings = []
        for relief, scale in ((-0.001, 1), (0.0007, 1), (0.0012, 0.65)):
            ring = []
            for u, v in ((0, -height), (width, 0), (0, height), (-width, 0)):
                z = 0.053 + scale * v
                r = 0.098 - (z - 0.036) / 6 + relief
                ring.append(bm.verts.new((cos_a*r - sin_a*u*scale, sin_a*r + cos_a*u*scale, z)))
            rings.append(ring)
        for a, b in zip(rings, rings[1:]):
            for j in range(4):
                k = (j + 1) % 4
                bm.faces.new((a[j], a[k], b[k], b[j]))
        bm.faces.new(tuple(reversed(rings[0])))
        bm.faces.new(tuple(rings[-1]))
    return _finalize_mesh_object("Pedestal_Bronze_Graduations", bm, bronze, parent=root, smooth=False)


def _build_pedestal(root, mats, rig_spec):
    """Turned slate footing with a recessed bronze bezel and a tapered crown."""
    top = rig_spec["pedestal_top_z"]
    segments = 72
    # Inset the two reveals between tangent support loops. The forearm
    # mount remains at the calibrated rig height above the ground plane.
    profile = [
        (0.000, 0.109), (0.001, 0.112), (0.003, 0.115),
        (0.005, 0.116), (0.015, 0.116), (0.017, 0.115),
        (0.018, 0.112), (0.021, 0.112), (0.022, 0.114),
        (0.024, 0.114), (0.028, 0.110), (0.030, 0.106),
        (0.031, 0.101), (0.033, 0.099), (0.036, 0.098),
        (0.072, 0.092), (0.074, 0.091), (0.075, 0.088),
        (0.078, 0.088), (0.079, 0.086), (0.082, 0.083),
        (0.084, 0.078), (top, 0.060),
    ]
    _make_loft_object("Pedestal_Slate_Base", [(z, r, r) for z, r in profile],
                      mats["slate"], parent=root, segments=segments)
    bronze = mats["bronze_trim"]
    for name, z, radius, gauge in (
            ("Lower", 0.0195, 0.1124, 0.0018),
            ("Lower_Fillet", 0.041, 0.0971, 0.0008),
            ("Upper_Fillet", 0.065, 0.0932, 0.0008),
            ("Upper", 0.076, 0.0888, 0.0025)):
        _make_torus_ring(f"Pedestal_Bronze_Ring_{name}", radius, gauge, bronze, parent=root,
                         location=(0, 0, z), segs_major=segments, segs_minor=8)
    if bronze != mats["slate"]:
        _engrave_foot(root, bronze, segments)
    _make_torus_ring("Forearm_Base_Collar", 0.044, 0.0045, bronze, parent=root,
                     location=(0, 0, top + 0.003), segs_major=48)


def _build_hand_22dof(wrist_joint, mats, rig_spec):
    """
    Build sculpted alabaster right hand + 5 articulated fingers matching rig-spec.json exactly.
    Local wrist frame:
      +Z = finger extension (upward)
      -Y = palm interior (faces viewer)
      -X = radial / thumb side
      +X = ulnar / pinky side
    """
    # Brushed-bronze wrist joint & cuff
    _make_sphere_object("Wrist_Ball_R", 0.026, (1.14, 0.84, 0.96), mats["joint"], parent=wrist_joint, segs=18, rings=12)
    _make_torus_ring("Wrist_Cuff_R", 0.031, 0.0042, mats["wrist_cuff"], parent=wrist_joint, location=(0, 0, -0.008), segs_major=26)

    # Sculpted alabaster palm (z = 0.004 to 0.095 m)
    palm_rings = [
        (0.004, 0.029, 0.017,  0.000,  0.000),
        (0.022, 0.037, 0.016, -0.001, -0.003),
        (0.048, 0.042, 0.014, -0.001, -0.002),
        (0.078, 0.043, 0.013,  0.000,  0.000),
        (0.092, 0.040, 0.011,  0.000,  0.000),
        (0.096, 0.032, 0.008,  0.000,  0.000),
    ]
    _make_loft_object("Palm_R", palm_rings, mats["hand"], parent=wrist_joint, segments=24)

    # Anatomical palmar muscle pads (thenar & hypothenar eminences)
    _make_sphere_object(
        "Thenar_R", 1.0, (0.018, 0.013, 0.027), mats["hand"],
        parent=wrist_joint, location=(-0.024, -0.008, 0.034), segs=16, rings=10,
    )
    _make_sphere_object(
        "Hypothenar_R", 1.0, (0.014, 0.011, 0.028), mats["hand"],
        parent=wrist_joint, location=(0.028, -0.006, 0.036), segs=16, rings=10,
    )

    finger_joints = {}

    # Four fingers (index, middle, ring, pinky) strictly from rig-spec.json
    for fname in ("index", "middle", "ring", "pinky"):
        fspec = rig_spec["fingers"][fname]
        fx, fy, fz = fspec["mcp_pos"]
        l1, l2, l3 = fspec["lengths"]
        rad = fspec["radius"]

        mcp = _make_empty(f"Hand_R_{fname}_MCP", parent=wrist_joint, location=(fx, fy, fz))
        _make_sphere_object(f"Knuckle_R_{fname}_MCP", rad * 1.04, (1.0, 0.96, 1.0), mats["joint"], parent=mcp, segs=14, rings=10)
        _make_phalanx_segment(f"Phalanx_R_{fname}_Prox", l1, rad, rad * 0.88, mats["hand"], parent=mcp, segs=16)

        pip = _make_empty(f"Hand_R_{fname}_PIP", parent=mcp, location=(0.0, 0.0, l1))
        _make_sphere_object(f"Knuckle_R_{fname}_PIP", rad * 0.90, (1.0, 0.96, 1.0), mats["joint"], parent=pip, segs=12, rings=8)
        _make_phalanx_segment(f"Phalanx_R_{fname}_Mid", l2, rad * 0.86, rad * 0.78, mats["hand"], parent=pip, segs=16)

        dip = _make_empty(f"Hand_R_{fname}_DIP", parent=pip, location=(0.0, 0.0, l2))
        _make_sphere_object(f"Knuckle_R_{fname}_DIP", rad * 0.78, (1.0, 0.95, 1.0), mats["joint"], parent=dip, segs=12, rings=8)
        _make_phalanx_segment(f"Phalanx_R_{fname}_Dist", l3, rad * 0.76, rad * 0.62, mats["hand"], parent=dip, segs=16, is_distal=True)

        finger_joints[fname] = (mcp, pip, dip)

    # Opposable Thumb strictly from rig-spec.json
    tspec = rig_spec["thumb"]
    bx, by, bz = tspec["base_pos"]
    brx, bry, brz = [math.radians(a) for a in tspec["base_rot_deg"]]
    tl1, tl2, tl3 = tspec["lengths"]
    trad = tspec["radius"]

    thumb_base = _make_empty("Hand_R_thumb_Base", parent=wrist_joint, location=(bx, by, bz), rotation=(brx, bry, brz))
    cmc = _make_empty("Hand_R_thumb_CMC", parent=thumb_base, location=(0.0, 0.0, 0.0))
    _make_sphere_object("Knuckle_R_thumb_CMC", trad * 1.04, (1.0, 0.96, 1.0), mats["joint"], parent=cmc, segs=14, rings=10)
    _make_phalanx_segment("Phalanx_R_thumb_Meta", tl1, trad * 1.02, trad * 0.93, mats["hand"], parent=cmc, segs=16)

    tmcp = _make_empty("Hand_R_thumb_MCP", parent=cmc, location=(0.0, 0.0, tl1))
    _make_sphere_object("Knuckle_R_thumb_MCP", trad * 0.94, (1.0, 0.96, 1.0), mats["joint"], parent=tmcp, segs=12, rings=8)
    _make_phalanx_segment("Phalanx_R_thumb_Prox", tl2, trad * 0.93, trad * 0.84, mats["hand"], parent=tmcp, segs=16)

    tip = _make_empty("Hand_R_thumb_IP", parent=tmcp, location=(0.0, 0.0, tl2))
    _make_sphere_object("Knuckle_R_thumb_IP", trad * 0.84, (1.0, 0.95, 1.0), mats["joint"], parent=tip, segs=12, rings=8)
    _make_phalanx_segment("Phalanx_R_thumb_Dist", tl3, trad * 0.82, trad * 0.68, mats["hand"], parent=tip, segs=16, is_distal=True)

    finger_joints["thumb"] = (cmc, tmcp, tip)
    return finger_joints


def build_hand_rig(mats, rig_spec):
    """Build complete upright right-hand bust on slate pedestal grounded at Z = 0.0 m."""
    root = _make_empty("Hand_Root", location=(0.0, 0.0, 0.0))
    _build_pedestal(root, mats, rig_spec)

    forearm_pos = tuple(rig_spec["forearm_joint_world"])
    forearm_len = rig_spec["forearm_length"]
    forearm_joint = _make_empty("Forearm_Joint", parent=root, location=forearm_pos)

    # Sculpted alabaster forearm stub rising along +Z
    forearm_rings = [
        (0.000, 0.040, 0.036),
        (0.025, 0.041, 0.037),
        (0.075, 0.037, 0.032),
        (0.125, 0.032, 0.026),
        (forearm_len - 0.006, 0.029, 0.022),
    ]
    _make_loft_object("Forearm_R", forearm_rings, mats["hand"], parent=forearm_joint, segments=26)

    wrist_off = tuple(rig_spec["wrist_offset_from_forearm"])
    wrist_joint = _make_empty("Wrist_Joint", parent=forearm_joint, location=wrist_off)
    fingers = _build_hand_22dof(wrist_joint, mats, rig_spec)

    return {
        "root": root,
        "forearm": forearm_joint,
        "wrist": wrist_joint,
        "fingers": fingers,
    }


# ---------------------------------------------------------------------------
# Pose Application (Strictly from pose.json, Zero Letter Presets)
# ---------------------------------------------------------------------------

def _set_bezier_interpolation():
    for action in bpy.data.actions:
        fcurves = []
        if hasattr(action, "fcurves") and action.fcurves is not None:
            fcurves.extend(action.fcurves)
        if hasattr(action, "layers"):
            for layer in action.layers:
                for strip in getattr(layer, "strips", []):
                    for bag in getattr(strip, "channelbags", []):
                        fcurves.extend(getattr(bag, "fcurves", []))
        for fc in fcurves:
            for kp in fc.keyframe_points:
                kp.interpolation = "BEZIER"
                kp.handle_left_type = "AUTO_CLAMPED"
                kp.handle_right_type = "AUTO_CLAMPED"


def apply_pose_keyframes(rig, pose_doc, rig_spec):
    coupling = rig_spec["thumb"]["cmc_coupling"]

    for kf in sorted(pose_doc["keyframes"], key=lambda k: k["frame"]):
        f = int(kf["frame"])

        rig["forearm"].rotation_euler = Euler(tuple(math.radians(a) for a in kf["forearm"]), "XYZ")
        rig["forearm"].keyframe_insert(data_path="rotation_euler", frame=f)

        rig["wrist"].rotation_euler = Euler(tuple(math.radians(a) for a in kf["wrist"]), "XYZ")
        rig["wrist"].keyframe_insert(data_path="rotation_euler", frame=f)

        # Thumb
        t = kf["thumb"]
        cmc, tmcp, tip = rig["fingers"]["thumb"]
        cmc_rx = math.radians(t["cmc_oppose"] * coupling["oppose_to_rx"])
        cmc_ry = math.radians(t["cmc_abduct"] * coupling["abduct_to_ry"] + t["cmc_oppose"] * coupling["oppose_to_ry"])
        cmc_rz = math.radians(t["cmc_oppose"] * coupling["oppose_to_rz"])
        cmc.rotation_euler = Euler((cmc_rx, cmc_ry, cmc_rz), "XYZ")
        tmcp.rotation_euler = Euler((math.radians(t["mcp"]), 0.0, 0.0), "XYZ")
        tip.rotation_euler = Euler((math.radians(t["ip"]), 0.0, 0.0), "XYZ")
        cmc.keyframe_insert(data_path="rotation_euler", frame=f)
        tmcp.keyframe_insert(data_path="rotation_euler", frame=f)
        tip.keyframe_insert(data_path="rotation_euler", frame=f)

        # Four fingers
        for fname in ("index", "middle", "ring", "pinky"):
            fd = kf[fname]
            mcp, pip, dip = rig["fingers"][fname]
            mcp.rotation_euler = Euler((
                math.radians(fd["mcp_flex"]),
                math.radians(-fd["mcp_splay"]),
                0.0,
            ), "XYZ")
            pip.rotation_euler = Euler((math.radians(fd["pip"]), 0.0, 0.0), "XYZ")
            dip.rotation_euler = Euler((math.radians(fd["dip"]), 0.0, 0.0), "XYZ")
            mcp.keyframe_insert(data_path="rotation_euler", frame=f)
            pip.keyframe_insert(data_path="rotation_euler", frame=f)
            dip.keyframe_insert(data_path="rotation_euler", frame=f)

    _set_bezier_interpolation()


# ---------------------------------------------------------------------------
# Scene Construction & Embedded glTF 2.0 Export
# ---------------------------------------------------------------------------

def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def _glb_to_embedded_gltf(glb_path, gltf_path):
    with open(glb_path, "rb") as f:
        data = f.read()
    magic, version, _ = struct.unpack_from("<III", data, 0)
    if magic != 0x46546C67 or version != 2:
        raise ValueError("Not a valid GLB 2.0 file")
    json_len, json_type = struct.unpack_from("<II", data, 12)
    if json_type != 0x4E4F534A:
        raise ValueError("Missing GLB JSON chunk")
    doc = json.loads(data[20:20 + json_len].decode("utf-8"))
    bin_off = 20 + json_len
    bin_chunk = b""
    if bin_off + 8 <= len(data):
        bin_len, bin_type = struct.unpack_from("<II", data, bin_off)
        if bin_type == 0x004E4942:
            bin_chunk = data[bin_off + 8:bin_off + 8 + bin_len]
    if isinstance(doc.get("buffers"), list) and len(doc["buffers"]) == 1:
        exact_len = doc["buffers"][0]["byteLength"]
        raw = bin_chunk[:exact_len]
        doc["buffers"][0] = {
            "byteLength": exact_len,
            "uri": "data:application/octet-stream;base64," + base64.b64encode(raw).decode("ascii"),
        }
    with open(gltf_path, "w", encoding="utf-8") as out:
        json.dump(doc, out, separators=(",", ":"))
        out.write("\n")


def build_pose_scene(pose_doc, out_gltf=None, material_mode="alabaster", tex_size=384):
    rig_spec = load_rig_spec()
    clear_scene()
    scene = bpy.context.scene
    scene.render.fps = int(pose_doc.get("fps", 24))
    scene.frame_start = 1
    scene.frame_end = int(pose_doc.get("frame_count", 48))

    mats = create_materials(tex_size=tex_size, material_mode=material_mode)
    rig = build_hand_rig(mats, rig_spec)
    apply_pose_keyframes(rig, pose_doc, rig_spec)

    hold_start, hold_end = pose_doc["hold_range"]
    apex_frame = int(round(0.5 * (hold_start + hold_end)))
    scene.frame_set(apex_frame)
    bpy.context.view_layer.update()

    if out_gltf:
        os.makedirs(os.path.dirname(os.path.abspath(out_gltf)), exist_ok=True)
        tf = tempfile.NamedTemporaryFile(suffix=".glb", delete=False)
        tmp_glb = tf.name
        tf.close()
        try:
            export_kwargs = dict(
                filepath=tmp_glb,
                export_format="GLB",
                export_yup=True,
                export_apply=False,
                export_current_frame=True,
                export_animations=True,
                export_animation_mode="SCENE",
                export_anim_scene_split_object=False,
                export_nla_strips=False,
                export_frame_range=True,
                export_frame_step=1,
                export_force_sampling=True,
                export_bake_animation=True,
                export_texcoords=True,
                export_normals=True,
                export_materials="EXPORT",
                export_cameras=False,
                export_lights=False,
                export_image_format="JPEG",
            )
            op_props = set(bpy.ops.export_scene.gltf.get_rna_type().properties.keys())
            filtered = {k: v for k, v in export_kwargs.items() if k in op_props}
            bpy.ops.export_scene.gltf(**filtered)
            _glb_to_embedded_gltf(tmp_glb, out_gltf)
        finally:
            if os.path.exists(tmp_glb):
                os.remove(tmp_glb)

    return rig, mats, apex_frame


# ---------------------------------------------------------------------------
# Cycles Quality Gauntlet Lighting & Camera Rendering
# ---------------------------------------------------------------------------

def _setup_studio_cycles(samples=48, res=(800, 600), backdrop_mode="museum"):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    if backdrop_mode == "museum":
        scene.cycles.max_bounces = 5
        scene.cycles.use_adaptive_sampling = True
        scene.cycles.adaptive_threshold = 0.05
    scene.render.resolution_x = res[0]
    scene.render.resolution_y = res[1]
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"

    vt_items = [i.identifier for i in scene.view_settings.bl_rna.properties["view_transform"].enum_items]
    scene.view_settings.view_transform = "AgX" if "AgX" in vt_items else "Filmic"
    look_items = [i.identifier for i in scene.view_settings.bl_rna.properties["look"].enum_items]
    if "AgX - Medium High Contrast" in look_items:
        scene.view_settings.look = "AgX - Medium High Contrast"
    elif "Medium High Contrast" in look_items:
        scene.view_settings.look = "Medium High Contrast"
    scene.view_settings.exposure = 0.15 if backdrop_mode == "museum" else 0.30

    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        if backdrop_mode == "readback_light":
            # Soft neutral cool-grey studio cyclorama for optimal hand segmentation
            bg.inputs["Color"].default_value = (0.14, 0.16, 0.19, 1.0)
            bg.inputs["Strength"].default_value = 0.90
        else:
            bg.inputs["Color"].default_value = (0.18, 0.24, 0.34, 1.0)
            bg.inputs["Strength"].default_value = 0.75

    # Keep the same neutral calibration for the hand-landmark readback.
    # The gallery needs a seamless sweep even at the low front view.
    bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=(1.8 if backdrop_mode == "readback_light" else 12.0), depth=0.012, location=(0, 0, -0.006))
    floor = bpy.context.active_object
    floor.name = "Studio_Floor"
    fmat = bpy.data.materials.new("StudioFloorMat")
    fmat.use_nodes = True
    fbsdf = fmat.node_tree.nodes.get("Principled BSDF")
    if backdrop_mode == "readback_light":
        _set_bsdf_input(fbsdf, ["Base Color"], (0.14, 0.16, 0.19, 1.0))
        _set_bsdf_input(fbsdf, ["Roughness"], 0.72)
    else:
        _set_bsdf_input(fbsdf, ["Base Color"], (0.024, 0.040, 0.066, 1.0))
        _set_bsdf_input(fbsdf, ["Roughness"], 0.91)
    floor.data.materials.append(fmat)

    target = (0.0, 0.0, 0.31)

    def add_area(name, loc, aim, energy, size, color):
        ldata = bpy.data.lights.new(name=name, type="AREA")
        ldata.energy = energy
        ldata.size = size
        ldata.color = color
        lobj = bpy.data.objects.new(name=name, object_data=ldata)
        bpy.context.collection.objects.link(lobj)
        lobj.location = loc
        lobj.rotation_euler = (Vector(aim) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        return lobj

    if backdrop_mode == "readback_light":
        # Clean, even-key 3-point studio lighting so palm & curled fingers stay well-lit for vision models
        add_area("Key_Softbox",  (-0.55, -0.95, 0.85), target, 42.0, 0.9, (1.0, 0.98, 0.95))
        add_area("Fill_Softbox", ( 0.70, -0.80, 0.55), target, 24.0, 1.0, (0.94, 0.96, 1.0))
        add_area("Rim_Softbox",  ( 0.25,  0.85, 0.80), target, 32.0, 0.8, (1.0, 0.95, 0.88))
    else:
        # Warm key, cool bounced light and a grazing highlight for the bronze joints.
        add_area("Key_Softbox",  (-0.66, -0.74, 0.84), target, 24.0, 0.59, (1.0, 0.802, 0.646))
        add_area("Fill_Softbox", ( 0.74, -0.58, 0.48), target, 10.0, 0.69, (0.60, 0.78, 1.0))
        add_area("Rim_Softbox",  ( 0.32,  0.63, 0.71), target, 20.0, 0.46, (0.68, 0.82, 1.0))

        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
        scene.view_settings.exposure = 0.06

    cam_data = bpy.data.cameras.new("StudioCam")
    cam_data.lens = 58.0
    cam_obj = bpy.data.objects.new("StudioCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    scene.camera = cam_obj
    return cam_obj


def _aim_camera(cam_obj, loc, target, lens=58.0):
    cam_obj.data.lens = lens
    cam_obj.location = loc
    cam_obj.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()


def _frame_sculpture(camera, meshes, direction, aspect, fill):
    """Fit the projected sculpture, including sideways and downward fingers."""
    # A telecentric view avoids perspective differences between letters.
    # Derive the footprint in image space so that the location of the wrist
    # and the shape of the fingers, including their tips, determine the crop.
    rotation = (-Vector(direction)).to_track_quat("-Z", "Y")
    points = []
    for obj in meshes:
        to_camera = rotation.inverted().to_matrix().to_4x4() @ obj.matrix_world
        points.extend(to_camera @ v.co for v in obj.data.vertices)
    low = Vector(min(p[i] for p in points) for i in range(3))
    high = Vector(max(p[i] for p in points) for i in range(3))
    size = high - low
    target = rotation @ ((low + high) / 2)
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = max(size.x, size.y * aspect) / fill
    camera.rotation_euler = rotation.to_euler()
    camera.location = target + Vector(direction).normalized() * 1.2


def render_gauntlet_views(out_dir, letter, samples=40, view_res=(800, 600)):
    """Fit two views of the mounted hand and two wrist-to-fingertip studies."""
    os.makedirs(out_dir, exist_ok=True)
    scene = bpy.context.scene
    wrist = bpy.data.objects["Wrist_Joint"]
    hand = [obj for obj in wrist.children_recursive if obj.type == "MESH"]
    model = [obj for obj in bpy.data.objects["Hand_Root"].children_recursive if obj.type == "MESH"]
    cam = _setup_studio_cycles(samples=samples, res=view_res, backdrop_mode="museum")
    bpy.context.view_layer.update()

    # Leave clear space above the geometry for the contact sheet captions.
    views = [
        ("hero_3q",     model, (-0.56, -0.84, 0.245), 0.82, "HERO 3/4 (RADIAL)"),
        ("front_palm",  hand,  ( 0.00, -1.00, 0.073), 0.77, "FRONT PALM (0 DEG)"),
        ("opposite_3q", model, ( 0.77, -0.64, 0.375), 0.82, "OPPOSITE 3/4 (ULNAR)"),
        ("macro_hand",  hand,  (-0.36, -0.87, 0.590), 0.83, "MACRO HANDSHAPE DETAIL"),
    ]
    rendered = []
    for tag, meshes, direction, fill, label in views:
        _frame_sculpture(cam, meshes, direction, view_res[0] / view_res[1], fill)
        path = os.path.join(out_dir, f"{letter}_{tag}.png")
        scene.render.filepath = path
        bpy.ops.render.render(write_still=True)
        rendered.append((tag, label, path))
    return rendered


def render_readback_cameras(out_dir, letter, material_mode="alabaster", samples=28, res=(768, 768)):
    """
    Render the 3 deterministic Rung 3 read-back cameras:
      - cam_front_0:    0 deg straight on palm
      - cam_radial_p30: +30 deg toward radial/thumb side (-X)
      - cam_ulnar_m30:  -30 deg toward ulnar/pinky side (+X)
    Framed cleanly on the hand + wrist/forearm so hand-landmark detectors see full anatomical context.
    """
    os.makedirs(out_dir, exist_ok=True)
    cam = _setup_studio_cycles(samples=samples, res=res, backdrop_mode="readback_light")
    scene = bpy.context.scene

    dist = 0.68
    target = (0.0, 0.0, 0.30)
    z_cam = 0.32

    specs = [
        ("cam_front_0",    0.0),
        ("cam_radial_p30", 30.0),
        ("cam_ulnar_m30", -30.0),
    ]
    paths = {}
    for cam_id, deg in specs:
        rad = math.radians(deg)
        # Positive deg moves camera toward radial/thumb side (-X) while staying in front (-Y)
        cx = -dist * math.sin(rad)
        cy = -dist * math.cos(rad)
        _aim_camera(cam, (cx, cy, z_cam), target, lens=52.0)
        out_path = os.path.join(out_dir, f"{letter}_{material_mode}_{cam_id}.png")
        scene.render.filepath = out_path
        bpy.ops.render.render(write_still=True)
        paths[cam_id] = out_path
    return paths
