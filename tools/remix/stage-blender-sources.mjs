// Keep Blender inputs alongside the downloaded pieces. Only the project
// manifest opts in. Release construction never imports a contributor script.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const MANIFEST = 'tools/blender-sources.json';
const MATERIALS = 'kit/materials/manifest.json';
const ALLOWED = new Set([
  'tools/build_part.py', 'tools/blender/export_part.py',
  'tools/blender/course_studio.py', 'tools/blender/course_materials.py',
  'tools/rig/signer_rig.py', 'tools/build-pose.py', 'tools/rig/hand_rig.py', 'tools/rig/rig-spec.json',
  'tools/refine_agave.py', 'tools/rockery/original.gltf', 'docs/ROCKERY.md',
  'kit/__init__.py', 'kit/lib/__init__.py', 'kit/lib/materials.py',
  'kit/lib/geom.py', 'kit/lib/cad.py', MATERIALS,
]);

// Reject links in parent directories as well as in the file itself.
function readInput(root, rel) {
  const parts = rel.split('/');
  let path = root;
  for (const [i, part] of parts.entries()) {
    path = join(path, part);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!(i === parts.length - 1 ? info?.isFile() : info?.isDirectory())) {
      throw new Error(`missing or linked Blender source: ${rel}`);
    }
  }
  return readFileSync(path);
}

function records(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) {
    throw new Error(`expected ${label} in ${MATERIALS}`);
  }
  return Object.values(value);
}

export function stageBlenderSources(root, stage) {
  if (!lstatSync(join(root, MANIFEST), { throwIfNoEntry: false })) return;
  const copy = (rel, expected) => {
    const data = readInput(root, rel);
    if (expected && (data.length !== expected.bytes ||
        createHash('sha256').update(data).digest('hex') !== expected.sha256)) {
      throw new Error(`material byte length or SHA-256 mismatch: ${rel}`);
    }
    const dest = join(stage, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, data);
    return data;
  };
  const doc = JSON.parse(copy(MANIFEST));
  if (doc?.version !== 1 || !Array.isArray(doc.files) || !doc.files.length ||
      doc.files.some(rel => !ALLOWED.has(rel)) || new Set(doc.files).size !== doc.files.length) {
    throw new Error(`expected version 1 and distinct allowed source paths in ${MANIFEST}`);
  }
  copy('REBUILD.md');
  for (const rel of doc.files) {
    const bytes = copy(rel);
    if (rel !== MATERIALS) continue;
    const materials = records(JSON.parse(bytes).materials, 'materials');
    for (const material of materials) {
      // Older material kits name a JPEG in this directory. The print kit
      // uses a repository-relative path with one subdirectory per material.
      for (const map of records(material.textures ?? material.maps, 'texture maps')) {
        const file = typeof map?.file === 'string' ? 'kit/materials/' + map.file : map?.path;
        if (typeof file !== 'string' || !/^kit\/materials\/(?:[a-z0-9_-]+\/)?[a-z0-9_-]+\.jpg$/i.test(file)) {
          throw new Error(`invalid material JPEG path in ${MATERIALS}`);
        }
        copy(file, map);
      }
    }
  }
}
