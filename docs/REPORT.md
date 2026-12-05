# Project A Quality Sample Report — ASL Fingerspelling (`fingerspelling-asl`)

> **Visibility & Ethics Gate:** Strictly **PRIVATE** (`loopfunder/fingerspelling-asl`, `open: false`, never opened on the live Desk). All 5 letters are tagged `"machine-checked"` in `reviews.json`. **Do not publish publicly until a fluent Deaf signer reviews and signs off on every letter.**

---

## Executive Summary

| Dimension | Result |
|---|---|
| **Sample Slots Built** | 5 static letters: **A, B, C, L, Y** (`poses/{a,b,c,l,y}/`) |
| **Contribution Format** | Pose-only (`pose.json` + `part.json`, zero contributor meshes/Python, zero letter presets exposed) |
| **Licence & Attestation** | `CC0-1.0` only (`ALLOWED_LICENCES = ['CC0-1.0']`), `"attested_original": true` enforced |
| **Rung 1 Deterministic Gate** | **5 / 5 PASS** (schema, anatomical limits, capsule collision `<= 4.5 mm`, 21-landmark FK classifier `87.5%–97.0%`) |
| **Test Suite (`npm test`)** | **15 / 15 PASS** (unit + adversarial rejection + glTF integrity + no-preset checks) |
| **Rung 3 Read-Back — Alabaster** | **0 / 15 detected (0%)** — MediaPipe HandLandmarker cannot read white alabaster + bronze knuckles |
| **Rung 3 Read-Back — Skin-Tone Swap** | **15 / 15 detected (100%)**, **14 / 15 top-1 correct (93.3%)**, **4 / 5 pass strict `>= 0.70` jury** (`A, B, L, Y` pass; `C` gets 3/3 top-1 `C` at median `0.667`) |
| **Interactive Word Speller** | Self-contained zero-CORS `speller.html` (spells `CAB`, `BAY`, `CALL`, `ALL`, `CLAY`, `BALLY` with smooth SLERP, live maker credit, `"machine-checked"` badge, and Left-Handed Mirror toggle) |

---

## 1. Checks Passed (Rung 1 Deterministic Sandbox Gate)

All 5 poses passed `node tools/desk-check/local.mjs` (`tools/desk-check/pose-part.mjs`):

| Slot | Letter | Licence | Attested | Frames / Hold | Max Capsule Penetration | FK Predicted | FK Confidence | Geometric Fit | Runner-Up |
|---|---|---|---|---|---:|---|---:|---:|---|
| `a` | **A** | `CC0-1.0` | `true` | `48f @ 24fps` (`14..34`) | `3.73 mm` (limit `4.50 mm`) | **A** | **93.1%** | `91.2%` | `S` (`3.5%`) |
| `b` | **B** | `CC0-1.0` | `true` | `48f @ 24fps` (`14..34`) | `0.00 mm` | **B** | **87.5%** | `74.4%` | `C` (`0.4%`) |
| `c` | **C** | `CC0-1.0` | `true` | `48f @ 24fps` (`14..34`) | `0.00 mm` | **C** | **96.1%** | `90.2%` | `O` (`0.2%`) |
| `l` | **L** | `CC0-1.0` | `true` | `48f @ 24fps` (`14..34`) | `0.00 mm` | **L** | **97.0%** | `92.3%` | `D` (`0.0%`) |
| `y` | **Y** | `CC0-1.0` | `true` | `48f @ 24fps` (`14..34`) | `0.00 mm` | **Y** | **95.1%** | `87.8%` | `I` (`0.1%`) |

Negative/adversarial unit tests (`test/pose-checker.test.mjs`) confirmed automatic rejection of:
- `CC-BY-4.0` or missing licence
- Missing or `false` `"attested_original"`
- Extra/mesh/script files (`part.gltf`, `build.py`) in contributor bundles
- Letter-named preset keys (`handshape: "L_SHAPE"`)
- Out-of-range anatomical joint angles (`pip: 145°`)
- Finger-segment capsule interpenetration (both on hold and on `neutral -> hold` transition)
- Wrong handshape in slot (`L` in slot `A`, near-confuser `S` fist in slot `A`)
- Static letter with non-empty `motion_path`

---

## 2. The #1 Unknown: Rendered Pixel Read-Back (Alabaster vs. Skin-Tone)

We rendered all **5 letters × 3 cameras (`0°`, `+30°` radial, `-30°` ulnar) × 2 materials = 30 Cycles renders** and ran Google's official **MediaPipe HandLandmarker (`v1.3.0`, `hand_landmarker.task`, Apache-2.0)**, feeding each camera's classified 3D `hand_world_landmarks` into LoopFunder's exact `aggregateJuryVotes` (`quorum: 3, minScore: 0.70`):

### Alabaster Porcelain + Brushed Bronze (Museum Render)
- **Detection rate: `0 / 15` (0%)** — Every single letter failed detection on all 3 cameras (`median = 0.000`).
- **Root cause:** White high-albedo porcelain segmented by reflective dark-bronze knuckle bands falls completely outside MediaPipe's human-hand RGB training distribution.

### Plain Matte Skin-Tone Swap (Read-Back Material Swap Only)
- **Detection rate: `15 / 15` (100%)**
- **Top-1 camera accuracy: `14 / 15` (93.3%)**

| Letter | Front `0°` | Radial `+30°` | Ulnar `-30°` | `aggregateJuryVotes` Median | Verdict (`>= 0.70`) |
|---|---:|---:|---:|---:|---|
| **A** | `A` (`94.9%`) | `A` (`95.3%`) | `A` (`97.2%`) | **0.952** | **PASS** |
| **B** | `B` (`83.8%`) | `B` (`49.0%`) | `B` (`86.4%`) | **0.837** | **PASS** |
| **C** | `C` (`64.3%`) | `C` (`66.8%`) | `C` (`93.1%`) | **0.667** | **FAIL** *(3/3 top-1 `C`; 0.033 below 0.70)* |
| **L** | `L` (`92.7%`) | `D` (`32.3%`, `L: 31.9%`) | `L` (`94.7%`) | **0.927** | **PASS** |
| **Y** | `Y` (`75.5%`) | `Y` (`79.0%`) | `Y` (`83.2%`) | **0.789** | **PASS** |

**Empirical conclusion:** Rendered pixel read-back **DOES work** on our pose-only rig — **provided the Rung 3 worker swaps the hand material to plain matte skin-tone (and removes dark wrist rings) exclusively during the read-back render pass**. The exported `part.gltf`, studio contact sheets, and Word Speller keep the full museum alabaster + bronze look.

---

## 3. Dataset Licence Audit Summary

Full details in `docs/RECOGNISER.md`:
- **Google ASL Fingerspelling / FSboard**: `CC-BY-4.0` (continuous sequences, attribution chain required) — not used.
- **`grassknoted/asl-alphabet`** (Kaggle): `GPL-2.0` (copyleft, single signer) — not used; downstream Kaggle/GitHub MIT CSV wrappers derive from it without documented upstream relicensing — not used.
- **`sid220/asl-now-fingerspelling`**: lacks clear independent multi-signer consent provenance — not used.
- **Chosen approach**: 100% licence-free deterministic 21-landmark geometric classifier grounded in published ASL handshape geometry (`tools/desk-check/lib/asl-classifier.mjs`), paired with Apache-2.0 Google MediaPipe `hand_landmarker.task` solely for pixel-to-landmark extraction in Rung 3.

---

## 4. Honest Visual & Technical Flaws Spotted (Quality Gauntlet Critique)

During our two-pass Cycles Quality Gauntlet (`Render -> Look -> Fix -> Re-render`), we caught and fixed four first-pass flaws:
- *Fixed:* Letter **A**'s thumb initially angled outward too far (`22°` abduction); shortened thumb segments from 93 mm to anatomical 84 mm and tucked thumb vertically beside the index finger.
- *Fixed:* Letter **B**'s thumb tip initially protruded slightly past the ulnar (pinky) edge of the palm; re-proportioned thumb and curled IP/MCP so the thumb rests cleanly over the palm center.
- *Fixed:* Macro tile initially cropped the fingertips of **B** and **L**, and the `MACRO HANDSHAPE DETAIL` pill clipped its right border; widened Macro framing and switched pill sizing to exact `textbbox()`.
- *Fixed:* Dark wrist cuff torus in `skin` read-back mode initially caused MediaPipe to misread `L` ulnar (`0% -> 94.7%` after swapping the wrist cuff to skin tone in read-back mode!).

**Remaining honest flaws / limitations for owner review:**
1. **Knuckle-to-phalanx seam scallops in extreme Macro (`contact-B.png`, `contact-C.png`):** Because bronze knuckle spheres intersect lofted alabaster phalanges directly without recessed socket collars, small scalloped intersection edges are visible at 100% macro zoom (clean at normal viewing distance).
2. **Slight inter-finger air gap on `B` (`contact-B.png`):** The four extended fingers have ~2 mm spacing so capsule collision checks pass cleanly with zero penetration. In fluent human ASL **B**, the four fingers press flush together; a Deaf signer should confirm whether this stylized separation is acceptable or if `B` should allow soft tangential contact.
3. **Curved `C` monocular depth compression in MediaPipe (`0.667` median vs `0.70` bar):** All 3 cameras correctly predicted `C` as top-1 (`64.3%`, `66.8%`, `93.1%`), but monocular Z-depth compression in front/`+30°` views lowered geometric fit slightly below `0.70`. Production Rung 3 should either add a `-45°` profile camera or use a calibrated `0.60` + `>= 2/3 top-1 agreement` rule for curved letters (`C, O, E`).
4. **No Deaf signer review yet:** All 5 poses were authored from published ASL handshape geometry and verified by machine checks only. Subtle palm orientation, thumb pad contact on `A`/`B`, and finger curve tension on `C` **must** be reviewed by a fluent Deaf signer before any public release or full 36-slot opening.

---

## 5. Owner-Review Artifacts

All artifacts are exported together in `samples/fingerspelling-asl/`:
- `contact-A.png`, `contact-B.png`, `contact-C.png`, `contact-L.png`, `contact-Y.png` (4-view Cycles Quality Gauntlet contact sheets)
- `speller.html` (standalone zero-CORS interactive Three.js Word Speller — double-click to open directly in any browser; try `"CAB"`, `"BAY"`, `"CALL"`, `"ALL"`, `"CLAY"`, `"BALLY"`, and toggle **Mirror: Left Hand**)
- `poses/{a,b,c,l,y}/{pose.json,part.json,part.gltf}` & `reviews.json`
- `REPORT.md`, `report.json`, and `RECOGNISER.md`
