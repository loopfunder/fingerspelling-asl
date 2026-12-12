import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getApexPoseFrame, JOINT_NAMES } from '../tools/desk-check/lib/hand-fk.mjs';
import { extractGltfQuatMapAtSample } from '../tools/build-speller-bundle.mjs';

const slots = [...'abcdefghijklmnopqrstuvwxyz0123456789'];
const read = (slot, file) => JSON.parse(readFileSync(new URL(`../poses/${slot}/${file}`, import.meta.url)));

test('static viewers show the held letter while the motion still begins and ends in neutral', () => {
  for (const slot of slots) {
    const gltf = read(slot, 'part.gltf');
    const pose = read(slot, 'pose.json');
    const { apexFrame } = getApexPoseFrame(pose);
    const hold = extractGltfQuatMapAtSample(gltf, apexFrame - 1);
    const start = extractGltfQuatMapAtSample(gltf, 0);
    const end = extractGltfQuatMapAtSample(gltf, pose.frame_count - 1);
    assert.deepEqual(start, end, `${slot} must return to rest`);
    assert.notDeepEqual(start, hold, `${slot} must have a distinct hold`);
    for (const name of JOINT_NAMES) {
      const joint = gltf.nodes.find(n => n.name === name);
      assert.ok(joint, `${slot} is missing ${name}`);
      const still = joint.rotation ?? [0, 0, 0, 1];
      const dot = still.reduce((sum, v, i) => sum + v * hold[name][i], 0);
      assert.ok(still.every((v, i) => Math.abs(v - Math.sign(dot) * hold[name][i]) < 2e-6),
        `${slot} still is missing the hold at ${name}`);
    }
  }
});

test('the hand is displayed on a grounded inlaid plinth with named embedded PBR maps', () => {
  for (const slot of slots) {
    const gltf = read(slot, 'part.gltf');
    const base = gltf.nodes.find(n => n.name === 'Pedestal_Slate_Base');
    const geometry = gltf.meshes[base.mesh].primitives[0].attributes;
    assert.ok(Math.abs(gltf.accessors[geometry.POSITION].min[1]) < 1e-6, `${slot} must rest on Y=0`);
    const inlay = gltf.nodes.find(n => n.name === 'Pedestal_Bronze_Graduations');
    assert.ok(inlay, `${slot} is missing its inlaid band`);
    const inlayMat = gltf.meshes[inlay.mesh].primitives[0].material;
    assert.equal(gltf.materials[inlayMat].name, 'BrushedBronzeJoint');
    const maps = new Set(gltf.images.map(img => img.name));
    assert.equal(maps.size, 9);
    for (const material of ['AlabasterPorcelain', 'BrushedBronzeJoint', 'SlatePedestal']) {
      const mat = gltf.materials.find(m => m.name === material);
      for (const ref of [mat.pbrMetallicRoughness.baseColorTexture,
                         mat.pbrMetallicRoughness.metallicRoughnessTexture, mat.normalTexture]) {
        const img = gltf.images[gltf.textures[ref.index].source];
        assert.ok(img.name.startsWith(material), `${slot} unnamed map for ${material}`);
        assert.equal(img.mimeType, 'image/jpeg');
        assert.ok(Number.isInteger(img.bufferView));
      }
    }
  }
});
