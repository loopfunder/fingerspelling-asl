# ASL Fingerspelling Recogniser & Licence Audit (`docs/RECOGNISER.md`)

This document records the primary-source dataset licence audit, the deterministic 21-landmark Forward Kinematics (FK) classifier used in the Rung 1 sandbox gate, and the empirical Rung 3 rendered pixel read-back test comparing museum alabaster vs. plain matte skin-tone materials.

---

## 1. Open 21-Landmark Dataset Licence Audit

Before building a recogniser, we audited candidate public ASL fingerspelling datasets against LoopFunder's strict provenance bar: **explicitly consented, non-scraped, openly licensed under `CC0-1.0`, `MIT`, or `Apache-2.0`** (no copyleft GPL contamination, no unconsented scraped video corpora).

| Dataset / Source | Format | Licence | Consented / Provenance Verdict |
|---|---|---|---|
| **Google ASL Fingerspelling Recognition / FSboard** (Kaggle / Google Research) | MediaPipe 3D hand landmarks (continuous fingerspelling phrases) | **CC-BY-4.0** | **Rejected for CC0/MIT-only training.** Attribution-required (CC-BY-4.0), and sequences are continuous word clips rather than isolated static letter holds. |
| **`grassknoted/asl-alphabet`** (Kaggle, 87k static images) | Raw RGB images (single signer) | **GPL-2.0** | **Rejected.** Copyleft GPL-2.0 licence; single signer; raw image corpus. |
| **Kaggle "ASL Mediapipe Landmarked Dataset" & GitHub MIT CSV wrappers** (e.g. `Valentinetemi/asl-sign-detection-mediapipe-rf`, `VivanRajath/ASL`, `KhaledEisa/Sign-Language-ML`) | Pre-extracted 21-landmark CSVs | Code/wrapper claims **MIT** | **Rejected.** Upstream images derive directly from `grassknoted/asl-alphabet` (**GPL-2.0**) without documented upstream relicensing or independent multi-signer consent. |
| **`sid220/asl-now-fingerspelling`** (Hugging Face) | Processed fingerspelling features | Config states **MIT** | **Rejected.** Lacks an independently documented, multi-signer consent & CC0/Apache provenance chain separate from competition/community corpora. |
| **Google MediaPipe Hand Landmarker (`hand_landmarker.task`)** | Pretrained 21-keypoint RGB hand detector | **Apache-2.0** | **Accepted** strictly as the Rung 3 pixel-to-21-landmark detector (no ASL letter weights; generic 21-joint hand geometry only). |

### Audit Conclusion

No independently consented, multi-signer, cleanly CC0/MIT/Apache-2.0 isolated-letter 21-landmark ASL dataset clears strict provenance review today. Following the strategy handoff's explicit fallback path:

> *"If no dataset clears: a rule table of finger states per letter (extended, curled, thumb placement, contacts) written from published handshape descriptions. Weaker, but licence-free."*

We implemented a **100% licence-free, deterministic geometric 21-landmark classifier** (`tools/desk-check/lib/asl-classifier.mjs`) authored directly from published ASL linguistics handshape specifications (finger extension/flexion, adduction/spread, thumb radial abduction vs. palmar opposition, and fingertip aperture).

---

## 2. Deterministic 21-Landmark FK & Geometric Classifier (Rung 1 Gate)

1. **Shared Rig Spec (`tools/rig/rig-spec.json`)**: Both the Blender builder (`tools/rig/hand_rig.py`) and the Node FK engine (`tools/desk-check/lib/hand-fk.mjs`) load the exact same palm anchors, phalanx segment lengths, capsule radii, thumb CMC coupling matrix, and `XYZ` Euler order.
2. **21-Landmark Layout**: Standard MediaPipe indexing (`0: WRIST`, `1..4: THUMB`, `5..8: INDEX`, `9..12: MIDDLE`, `13..16: RING`, `17..20: PINKY`).
3. **Rigid-Transform & Scale-Invariant Palm Frame**: Constructed directly from landmarks `(0: WRIST, 5: INDEX_MCP, 9: MIDDLE_MCP, 17: PINKY_MCP)`:
   - `palmScale = ||lm[9] - lm[0]||`
   - `palmUp = normalize(lm[9] - lm[0])`
   - `palmNormal = normalize(cross(palmUp, lm[5] - lm[17]))`
   - `palmRadial = normalize(cross(palmNormal, palmUp))`
4. **Anatomical Feature Vector**:
   - Per-finger curl (`(mcpBend + pipBend + dipBend) / 245°`), chord straightness, and tip elevation
   - Thumb straightness, radial outward alignment (`dot(thumbDir, palmRadial)`), vertical alignment (`dot(thumbDir, palmUp)`), palmar forward projection (`dot(thumbDir, palmNormal)`), palmar cross-over distance (`thumbTipAcross`), and thumb-to-index-tip / thumb-to-middle-tip aperture
   - Inter-finger spread (`indexMiddleGap`, `pinkyThumbSpan`)
5. **Confuser Guard**: Templates include not just the 5 sample letters (`A, B, C, L, Y`) but also key ASL near-confusers (`S, O, D, I, V, W, F, 5`) so submitting `S` (thumb crossed over front of fist) into slot `A` or `O` into slot `C` is cleanly rejected.
6. **Confidence Formula**: Calibrated posterior over templates damped by absolute geometric fit (`posterior * fit^0.35`), preventing out-of-distribution poses from passing by being merely the least-bad template. Minimum sandbox gate threshold: **`0.70`**.

---

## 3. Rung 3 Empirical Pixel Read-Back Test (30 Cycles Renders)

**The #1 Technical Unknown:** Can an off-the-shelf hand-landmark detector (`MediaPipe HandLandmarker v1.3.0`, `hand_landmarker.task`, Apache-2.0) detect the sculpted museum **alabaster porcelain + brushed bronze** hand, or does Rung 3 read-back require a **plain matte skin-tone material swap**?

### Experimental Setup
- **5 letters**: `A`, `B`, `C`, `L`, `Y` (at hold apex frame `24`).
- **3 fixed cameras**: `cam_front_0` (`0°`), `cam_radial_p30` (`+30°` toward thumb), `cam_ulnar_m30` (`-30°` toward pinky).
- **2 materials**: `alabaster` (museum porcelain + bronze knuckles) vs. `skin` (plain matte skin-tone swap on hand & knuckles, read-back render only).
- **30 renders total** (`768×768` Cycles PNGs), evaluated with `min_detection_confidence = 0.25`.
- Each camera's 3D `hand_world_landmarks` (converted via a pure `SO(3)` 180° X-rotation `[x, -y, -z]` into right-handed palm-up space) is classified by the exact same `classifyLandmarks()` function and submitted as one deterministic judge vote to `aggregateJuryVotes(votes, { quorum: 3, minScore: 0.70 })`.

### Empirical Results

| Material | MediaPipe Detections | Top-1 Correct Cameras | Letters Passing Jury (`>= 0.70`) |
|---|---:|---:|---:|
| **Alabaster Porcelain + Bronze** | **0 / 15 (0%)** | **0 / 15 (0%)** | **0 / 5** |
| **Plain Matte Skin-Tone Swap** | **15 / 15 (100%)** | **14 / 15 (93.3%)** | **4 / 5** (`A, B, L, Y` pass; `C` 3/3 top-1 `C` at median `0.667`) |

#### Per-Letter Breakdown (Plain Matte Skin-Tone Read-Back)

| Letter | FK Gate (Rung 1) | Front `0°` | Radial `+30°` | Ulnar `-30°` | Jury Median | Jury Verdict (`>= 0.70`) |
|---|---:|---:|---:|---:|---:|---|
| **A** | `A` (`93.1%`) | `A` (`94.9%`) | `A` (`95.3%`) | `A` (`97.2%`) | **0.952** | **PASS** |
| **B** | `B` (`87.5%`) | `B` (`83.8%`) | `B` (`49.0%`) | `B` (`86.4%`) | **0.837** | **PASS** |
| **C** | `C` (`96.1%`) | `C` (`64.3%`) | `C` (`66.8%`) | `C` (`93.1%`) | **0.667** | **FAIL** *(3/3 top-1 `C`, 0.033 shy of 0.70)* |
| **L** | `L` (`97.0%`) | `L` (`92.7%`) | `D` (`32.3%`, `L: 31.9%`) | `L` (`94.7%`) | **0.927** | **PASS** |
| **Y** | `Y` (`95.1%`) | `Y` (`75.5%`) | `Y` (`79.0%`) | `Y` (`83.2%`) | **0.789** | **PASS** |

### Key Takeaways for Production Rung 3
1. **Skin-tone swap is mandatory for MediaPipe read-back.** White alabaster porcelain with metallic bronze knuckles produced `0/15` detections; swapping solely the read-back render material to plain matte skin-tone immediately produced `15/15` (`100%`) detections while keeping the museum alabaster aesthetic 100% untouched in `part.gltf` and all user-facing renders.
2. **3-camera median voting proved its value.** On `L`, the `+30°` radial camera foreshortened the extended thumb (`L: 31.9%` vs `D: 32.3%`), yet the 3-camera median (`0.927`) cleanly passed because `0°` (`92.7%`) and `-30°` (`94.7%`) had clear silhouettes. Similarly on `B`, `+30°` radial dipped to `49.0%` while `0°` (`83.8%`) and `-30°` (`86.4%`) carried the median to `0.837`.
3. **Monocular depth compression on curved `C`:** All 3 cameras predicted `C` as top-1 (`64.3%`, `66.8%`, `93.1%`), but MediaPipe slightly compressed monocular Z-depth in the `0°` and `+30°` views (leaving median `0.667`, `0.033` below `0.70`). In a full 36-slot rollout, either (a) calibrating the Rung 3 read-back threshold for monocular depth noise (`0.60` + requiring `>= 2/3` top-1 letter agreement), or (b) adding a `-45°` profile camera for curved handshapes (`C`, `O`, `E`) will make curved letters pass reliably without weakening discrimination.
4. **MediaPipe selfie-handedness quirk:** MediaPipe labeled non-mirrored viewer-facing right-hand renders as `"Left"` on 11/15 views (standard MediaPipe selfie-camera convention). Our palm-frame classifier does not depend on MediaPipe's handedness string and stays robust.
