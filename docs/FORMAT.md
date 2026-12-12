# Pose-Only Contribution Format (`pose-set`)

Contributors to `fingerspelling-asl` submit **joint angles only** — never meshes, textures, or Blender scripts. The repository's trusted build pipeline (`tools/build-pose.py`) applies your `pose.json` onto the shared sculpted alabaster 22-DOF right-hand rig (`tools/rig/hand_rig.py`) to guarantee visual uniformity and remove untrusted geometry/code risks.

## Bundle Files (`max_bundle_files = 2`)

Use exactly two UTF-8 JSON files in `poses/<slot>/`. Check a single pose with `node tools/desk-check/local.mjs a`, replacing `a` with its slot ID.

1. `part.json` (<= 4 KiB)
2. `pose.json` (<= 16 KiB)

The total bundle cap is 24,576 bytes. Both individual file limits still apply.

---

## `part.json`

```json
{
  "slot": "a",
  "letter": "A",
  "licence": "CC0-1.0",
  "handle": "~your-handle",
  "attested_original": true,
  "note": "Optional brief description of the handshape (4-240 chars)."
}
```

Rules enforced by `tools/desk-check/pose-part.mjs`:
- `licence` MUST be `"CC0-1.0"` (`ALLOWED_LICENCES = ['CC0-1.0']`).
- `"attested_original": true` is mandatory. By submitting, you confirm you or your agent authored this pose and can dedicate it under CC0-1.0.
- `slot` must match `letter.toLowerCase()`.

---

## `pose.json`

Explicit 22-DOF right-hand joint angles (in degrees) plus forearm and wrist orientation, on a `24 fps` track following `neutral -> letter (hold) -> neutral`.

**No letter-named handshape presets exist in this rig.** Every joint angle must be authored explicitly within the anatomical joint limit table defined in `tools/rig/rig-spec.json`.

### Right-Hand Coordinate Convention
- Upright forearm and hand on a dark-slate pedestal (`Z = 0.0 m`).
- In neutral rest (`wrist = [0, 0, 0]`):
  - Fingers extend upward along `+Z`.
  - Palm interior faces `-Y` (viewer / receiver).
  - Radial (thumb) side is `-X`; ulnar (pinky) side is `+X`.
- Finger `mcp_flex`, `pip`, `dip` > `0°` curl fingers forward toward the palm (`-Y`).
- Finger `mcp_splay` > `0°` fans toward the thumb (`-X`); `< 0°` fans toward the pinky (`+X`).
- Thumb `cmc_abduct` > `0°` extends radially outward (`-X`); `cmc_oppose` > `0°` sweeps palmar-ulnarly across the palm (`-Y` / `+X`) with coupled saddle pronation.

### Schema & Anatomical Limits (`tools/rig/rig-spec.json`)

| Joint | Fields (degrees) | Limits |
|---|---|---|
| `forearm` | `[rx, ry, rz]` | `rx: [-30, 30]`, `ry: [-35, 35]`, `rz: [-45, 45]` |
| `wrist` | `[rx, ry, rz]` | `rx: [-65, 70]`, `ry: [-35, 35]`, `rz: [-90, 90]` |
| `thumb` | `cmc_oppose`, `cmc_abduct`, `mcp`, `ip` | `[-10, 92]`, `[-15, 72]`, `[-10, 65]`, `[-10, 80]` |
| `index` | `mcp_flex`, `mcp_splay`, `pip`, `dip` | `[-15, 98]`, `[-20, 30]`, `[0, 110]`, `[0, 85]` |
| `middle` | `mcp_flex`, `mcp_splay`, `pip`, `dip` | `[-15, 98]`, `[-20, 20]`, `[0, 110]`, `[0, 85]` |
| `ring` | `mcp_flex`, `mcp_splay`, `pip`, `dip` | `[-15, 98]`, `[-25, 20]`, `[0, 110]`, `[0, 85]` |
| `pinky` | `mcp_flex`, `mcp_splay`, `pip`, `dip` | `[-15, 98]`, `[-35, 20]`, `[0, 110]`, `[0, 85]` |

### Timing & Motion Path
- `fps`: strictly `24`.
- `frame_count`: integer in `[36, 96]`.
- `hold_range`: `[startFrame, endFrame]`, at least `12` interior frames.
- Supply 4–24 `keyframes` in strictly ascending order starting at `frame: 1` (`phase: "neutral"`) and ending at `frame: frame_count` (`phase: "neutral"`), with at least two `phase: "hold"` (or `"motion"` for `J`/`Z`) keyframes spanning `hold_range`.
- `motion_path`: `null` (or `[]`) for the 34 static letters/digits; required array of `>= 3` `[x, y, z]` trajectory points for dynamic letters `J` and `Z`.

### Automated Gates
1. **Sandbox Gate (`tools/desk-check/pose-part.mjs`)** — The checker verifies strict JSON, CC0-1.0, `attested_original: true` and anatomical limits. It checks finger interpenetration (at most 4.5 mm) at every integer frame and at subframe samples between consecutive keyframes. The 21-landmark classifier must identify the requested letter or digit with confidence of at least 0.70.
2. **Rung 3 Rendered Read-Back**: trusted Blender build renders 3 camera views (`0°`, `+30°` radial, `-30°` ulnar), runs MediaPipe HandLandmarker, and aggregates camera votes through `aggregateJuryVotes`.
3. **Human Endorsement (`reviews.json`)**: after merge, a fluent Deaf signer reviews each letter. Until endorsed in `reviews.json`, every letter displays `"machine-checked"` and the project MUST NOT be posted publicly.
