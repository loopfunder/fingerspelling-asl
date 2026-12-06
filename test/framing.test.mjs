import test from 'node:test';
import assert from 'node:assert/strict';
import { drawingBufferSize, fitCameraDistance, CAMERA_VFOV_DEG, FRAME_MARGIN } from '../src/speller.js';

// Canvas boxes measured in Chromium after the layout fix, at the three sizes the spec names.
// [viewport, devicePixelRatio, canvas CSS width, canvas CSS height]
const SIZES = [
  ['1440x900', 2, 1070, 867],
  ['1024x768', 2, 654, 707],
  ['375x812', 3, 375, 460],
];

for (const [label, dpr, cssW, cssH] of SIZES) {
  test(`drawing buffer keeps the canvas box shape at ${label}`, () => {
    const { width, height, pixelRatio } = drawingBufferSize(cssW, cssH, dpr);
    assert.equal(pixelRatio, Math.min(dpr, 2), 'pixel ratio is capped at 2');
    assert.equal(width, Math.round(cssW * pixelRatio));
    assert.equal(height, Math.round(cssH * pixelRatio));
    assert.ok(Math.abs(width / height - cssW / cssH) < 0.005, `buffer ${width}x${height} must match box ${cssW}x${cssH}`);
  });

  test(`camera distance fits the whole hand in both directions at ${label}`, () => {
    const radius = 0.13;
    const aspect = cssW / cssH;
    const dist = fitCameraDistance({ radius, vfovDeg: CAMERA_VFOV_DEG, aspect, margin: FRAME_MARGIN });
    const angular = Math.asin(radius / dist); // half-angle the hand sphere takes up
    const halfV = (CAMERA_VFOV_DEG * Math.PI) / 360;
    const halfH = Math.atan(Math.tan(halfV) * aspect);
    assert.ok(angular <= halfV + 1e-9, `hand taller than the view at ${label}`);
    assert.ok(angular <= halfH + 1e-9, `hand wider than the view at ${label}`);
    // Not lost in the frame either: the hand fills at least half of the narrower direction.
    assert.ok(Math.tan(angular) / Math.tan(Math.min(halfV, halfH)) >= 0.5, `hand too small at ${label}`);
  });
}

test('drawing buffer never distorts small boxes (no per-side minimum)', () => {
  const { width, height } = drawingBufferSize(300, 200, 1);
  assert.equal(width, 300);
  assert.equal(height, 200);
  const zero = drawingBufferSize(0, 0, 2);
  assert.ok(zero.width >= 1 && zero.height >= 1);
});

test('portrait boxes need a farther camera than landscape ones', () => {
  const wide = fitCameraDistance({ radius: 0.13, vfovDeg: CAMERA_VFOV_DEG, aspect: 1070 / 867, margin: FRAME_MARGIN });
  const tall = fitCameraDistance({ radius: 0.13, vfovDeg: CAMERA_VFOV_DEG, aspect: 375 / 460, margin: FRAME_MARGIN });
  assert.ok(tall > wide);
});
