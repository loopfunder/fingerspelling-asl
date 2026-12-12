import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
test('Mobile and offline review keep the control hint and signer notice with the speller', () => {
  const doc = readFileSync('index.html','utf8');
  assert.ok(doc.includes('role="note"'));
  assert.ok(doc.includes('<strong>MACHINE-CHECKED · PENDING FLUENT DEAF SIGNER REVIEW</strong>'));
  assert.ok(doc.includes('aria-label="3D hand preview"'));
  assert.ok(doc.includes('id="word-input"'));
  assert.ok(!/<link[^>]+rel=["']stylesheet/i.test(doc));
});
