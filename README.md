# ASL Fingerspelling Atlas (`fingerspelling-asl`)

> **Pending Fluent Deaf Signer Review — Machine-Checked Only**
>
> This repository contains the full 36-slot `pose-set` catalog (**A–Z, 0–9**).
> Per project policy, **no fingerspelling content may be marked reviewed until a fluent Deaf signer reviews and signs off on each letter in `reviews.json`**.

[**Reading a pose before playback**](docs/CRAFT.md) shows how a still and a moving hand work together.

## What Is Inside

- **Pose-only contribution format (`poses/<slot>/pose.json` + `part.json`)**: Contributors submit explicit 22-DOF right-hand joint angles (`CC0-1.0`, `"attested_original": true`) across all 36 slots (`a–z`, `0–9`, with dynamic `motion_path` for `j` and `z`) — never meshes or Blender Python. Zero letter-named presets are exposed.
- **Shared museum-grade alabaster rig (`tools/rig/hand_rig.py` + `rig-spec.json`)**: Trusted build script (`tools/build-pose.py`) converts verified `pose.json` files into embedded PBR glTF 2.0 (`part.gltf`) with warm alabaster porcelain, brushed-bronze articulated knuckles, and a chamfered dark-slate plinth, plus apex-frame `.usdz` and binary `.glb` via `tools/remix/build-formats.mjs`.
- **Deterministic sandbox gate (`tools/desk-check/pose-part.mjs`)**: Strict JSON, CC0-1.0 only, `attested_original: true`, anatomical joint limits, capsule finger-segment interpenetration test on actual rig segment lengths, and deterministic 21-landmark Forward Kinematics + licence-free geometric ASL handshape classifier (`docs/RECOGNISER.md`).
- **Rung 3 rendered pixel read-back (`tools/readback-eval.py` + `tools/desk-check/jury-readback.mjs`)**: Empirical 3-camera MediaPipe HandLandmarker read-back comparing museum alabaster porcelain vs. plain matte skin-tone material swap, aggregated through `aggregateJuryVotes`.
- **Interactive Word Speller (`index.html` + `src/speller.js`)**: Type `"HELLO"`, `"SIGN"`, `"DEAF"`, `"JAZZ"`, `"QUIZ"`, `"2026"` and watch the shared alabaster hand smoothly SLERP between merged poses, displaying each slot's maker credit, `"machine-checked"` / `"signer-reviewed"` badge, AR Quick Look `.usdz` / `.glb` / `.gltf` links, and a **Left-Handed Mirror** toggle.

## Quick Verification

```bash
npm run check   # Deterministic sandbox gate on all 36 poses (a–z, 0–9)
npm test        # Unit, security, remix, and smoke test suite
npm run formats # Build .glb and apex-frame .usdz into dist/formats (requires Blender)
npm run release # Build deterministic release archive (requires Blender)
npm run serve   # Open http://localhost:8080/ to try the Word Speller
```

## Licences

- **Code** (`tools/`, `src/`, `test/`): Apache-2.0 (`LICENSE`)
- **Pose data & built assets** (`poses/`, `desk/`): CC0-1.0 (`LICENSE-ASSETS`)
- **Vendored Three.js** (`vendor/three.mjs`): MIT (`vendor/THREE-LICENSE`)

## Use these poses

Every built piece is CC0-1.0, free to use for anything with no conditions. To build with them:

- Instructions for an agent or developer: https://loopfunder.github.io/fingerspelling-asl/use.txt
- The catalogue of built poses (shared rig spec, pose JSON, glTF, GLB, USDZ URLs, and SHA-256 hashes): https://loopfunder.github.io/fingerspelling-asl/catalog.json

Rebuild the catalogue locally:

```sh
node tools/remix/build-pose-catalog.mjs --site _site --out catalog.json
```
