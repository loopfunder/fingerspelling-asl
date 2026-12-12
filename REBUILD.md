# Rebuild ASL Fingerspelling Atlas in Blender

Extract the whole ZIP and work from its top folder. Use Blender 5.3.0 for the examples. Review Python source before running it. The commands use local files and write previews to separate paths. Choose an unused output name if you have run a command before.

The shared hand rig reads pose.json. The example builds a local copy of letter A. Keep the review ledger with the project. A local rebuild does not confer signer approval or change any review status.

## Build the hand

```sh
blender -b --factory-startup --disable-autoexec --offline-mode --threads 2 \
  --python-exit-code 1 -P tools/build-pose.py -- --pose poses/a/pose.json --out a-preview.gltf
```

The [source inventory](tools/blender-sources.json) lists the shared inputs. Keep the original metadata and the maker credits in CREDITS.txt and catalog.json. Preserve the licence and identify your changes when sharing a modified model.
