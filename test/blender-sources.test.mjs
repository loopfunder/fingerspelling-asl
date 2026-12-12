import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { stageBlenderSources } from '../tools/remix/stage-blender-sources.mjs';

test('the Blender download preserves every declared rebuild input', t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const stage = mkdtempSync(join(tmpdir(), 'blender-inputs-'));
  t.after(() => rmSync(stage, { recursive: true, force: true }));
  stageBlenderSources(root, stage);
  const manifest = 'tools/blender-sources.json';
  const { files } = JSON.parse(readFileSync(join(root, manifest)));
  const expected = [manifest, 'REBUILD.md', ...files];
  const materials = 'kit/materials/manifest.json';
  if (files.includes(materials)) {
    const kit = JSON.parse(readFileSync(join(root, materials)));
    for (const material of Object.values(kit.materials)) {
      for (const map of Object.values(material.maps ?? material.textures)) {
        expected.push(map.path ?? 'kit/materials/' + map.file);
      }
    }
  }
  for (const file of expected) {
    assert.ok(readFileSync(join(stage, file)).equals(readFileSync(join(root, file))), file);
  }
});
