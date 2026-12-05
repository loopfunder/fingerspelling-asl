# Mobile layout and WebGL audit — December 5, 2026

The speller kept submitting unchanged WebGL draws after Pause. Its mobile metadata also covered the hand. This change moves the HUD above the mobile canvas and skips GPU rendering while paused or hidden; camera, mirror, playback and resize controls still request fresh frames. Canvas sizing uses the displayed canvas rectangle, excluding the HUD.

Audited and rebased onto upstream `a2d4d8f2855c48a18f6eacb9b069318f8fb16037`, preserving its pose-animation, metadata and trusted CI gate changes. No pose assets were modified.

## Evidence

Dedicated desktop Chromium with a 390 × 844 viewport, DPR 3 (renderer capped at 2). These are **emulated mobile screenshots, not physical-device evidence**.

| Before | After |
| --- | --- |
| ![Metadata overlays the hand](mobile-before.png) | ![Metadata is above the hand](mobile-after.png) |

An independent instrumented Chromium check counted 7,290 WebGL draws in 1.5 seconds after Pause on the live version and **zero** in the candidate. The remaining rAF callbacks continue; this is GPU idle, not a promise of zero CPU activity or measured battery savings. Final canvas is 390 × 460 CSS pixels and 780 × 920 framebuffer pixels, preserving its aspect. No horizontal overflow or runtime errors.

## Regression validation

`npm test`: 19 passed. `test/mobile.browser.mjs` checks HUD/canvas separation, framebuffer aspect, overflow, paused draws, mirror invalidation, hidden-page draws and playback resumption. The overlap, paused-rendering and aspect assertions were observed failing before their fixes.

Run the browser regression with an existing Chromium installation:

```sh
PLAYWRIGHT_CORE=/path/to/playwright-core CHROMIUM_PATH=/path/to/chromium node test/mobile.browser.mjs
```

## Bundle and device limits

Gzip already works: live encoded payload about 207 KB, decoded about 492 KB. The shared rig accounts for about 98% of the raw bundle. At current record sizes the remaining 31 slots add roughly 46 KB raw, with future motion/notes varying. No speculative per-letter loading architecture was added: every letter uses the shared rig.

A paired iPhone 15 Pro was listed by `devicectl`, but Safari inspection could not connect (no USB device; Wi-Fi discovery timed out). **Physical iPhone/Safari FPS, thermal behavior and touch performance remain unverified.** Desktop Chromium draw counts do not establish a mobile frame-rate improvement.

The trusted pose-only `desk-check` deliberately rejects infrastructure/runtime PRs; this maintainer change needs maintainer handling. The contribution boundary is preserved.
