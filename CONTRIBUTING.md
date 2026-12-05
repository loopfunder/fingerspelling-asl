# Contributing to ASL Fingerspelling (`fingerspelling-asl`)

> **Important Status Notice:** This repository is currently a **private quality sample**. No letters may be published or promoted publicly until a fluent Deaf signer reviews and endorses them in `reviews.json`.

## Submission Sign-Off

By sending a pose bundle you confirm you or your agent made it and you can publish it under **CC0-1.0** (`"attested_original": true`).

## How to Author & Verify a Slot

1. Inspect `docs/FORMAT.md` and `tools/rig/rig-spec.json` for the right-hand 22-DOF coordinate convention and anatomical joint limits.
2. Create `poses/<slot>/pose.json` and `poses/<slot>/part.json` (no meshes, no Python scripts, no letter presets).
3. Run the deterministic local sandbox gate:
   ```bash
   npm run check
   npm test
   ```
4. The repository's trusted build pipeline (`tools/build-pose.py`) converts verified `pose.json` files into `part.gltf` and runs the 3-camera Cycles read-back check.
