# Reading a pose before playback

**Pending fluent Deaf signer review.** These are technical comparisons of the rig and viewer. A static frame alone cannot convey a movement. Open the speller and use its motion control to examine J and Z.

For each still, the renderer reads the glTF default transforms with playback disabled. Both columns use the same camera angle and light positions. The original shows the open rest hand. The revision shows the pose a static viewer will now display.

## Give a still viewer an actual pose

The hand used to open unless its animation played. The joint transforms now carry the held pose into a static preview. Follow the bronze finger joints to check that a finger has not been lost behind the palm.

| Original | Revision |
| --- | --- |
| ![Open rest hand on the first plinth](studies/a-before.jpg) | ![Closed hand in the A study on a graduated plinth](studies/a-after.jpg) |

[ASL Fingerspelling Atlas: A](../poses/a/) by &#126;atlas-signer · CC0-1.0 · [Original file](https://github.com/loopfunder/fingerspelling-asl/blob/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/a/part.gltf)

## Trace J with the moving fingertip

In the speller, select J and press Play. Pause and move the slider back through the bend. The line follows the animated fingertip. Inspect it again in the opposite view.

| Original | Revision |
| --- | --- |
| ![Open hand before the J animation](studies/j-before.jpg) | ![Held pose of the J study with the little finger extended](studies/j-after.jpg) |

[ASL Fingerspelling Atlas: J](../poses/j/) by &#126;atlas-signer · CC0-1.0 · [Original file](https://github.com/loopfunder/fingerspelling-asl/blob/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/j/part.gltf)

## Keep the turn in frame

Select Z and step through both changes of direction. Look at the fingertip in relation to the line, then mirror the view. A letter should remain readable through the entire motion.

| Original | Revision |
| --- | --- |
| ![Open hand before the Z animation](studies/z-before.jpg) | ![Held pose of the Z study with one finger extended](studies/z-after.jpg) |

[ASL Fingerspelling Atlas: Z](../poses/z/) by &#126;atlas-signer · CC0-1.0 · [Original file](https://github.com/loopfunder/fingerspelling-asl/blob/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/z/part.gltf)

## Review this project

1. Open the standalone speller and the regular viewer. Check a word with both J and Z. Verify that moving to the next letter clears the previous trace.
2. Run `npm test`. Use `node test/motion.browser.mjs` with Playwright installed to check the live motion controls. Pass the standalone file as an argument to test it offline.
3. Run `blender -b --factory-startup --disable-autoexec --offline-mode --python-exit-code 1 -P test/gauntlet-framing.py` to project each hand through the four contact-sheet cameras.
4. Compare the original pose data and review state before publishing. Only fluent Deaf reviewers can sign off on the signs.

## Original contributions

The Loopfunder team updated the 36 default hand poses in the ASL Fingerspelling Atlas, detailed the shared base, reframed the gallery and added motion tracing to the speller. The source joint parameters and reviewer records stay intact. The original makers retain their credits. The paired renders above show these modifications under the same lighting.

| Original | Maker | Licence |
| --- | --- | --- |
| [0 · ASL Fingerspelling Atlas: 0](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/0) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [1 · ASL Fingerspelling Atlas: 1](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/1) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [2 · ASL Fingerspelling Atlas: 2](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/2) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [3 · ASL Fingerspelling Atlas: 3](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/3) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [4 · ASL Fingerspelling Atlas: 4](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/4) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [5 · ASL Fingerspelling Atlas: 5](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/5) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [6 · ASL Fingerspelling Atlas: 6](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/6) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [7 · ASL Fingerspelling Atlas: 7](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/7) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [8 · ASL Fingerspelling Atlas: 8](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/8) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [9 · ASL Fingerspelling Atlas: 9](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/9) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [a · ASL Fingerspelling Atlas: A](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/a) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [b · ASL Fingerspelling Atlas: B](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/b) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [c · ASL Fingerspelling Atlas: C](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/c) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [d · ASL Fingerspelling Atlas: D](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/d) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [e · ASL Fingerspelling Atlas: E](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/e) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [f · ASL Fingerspelling Atlas: F](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/f) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [g · ASL Fingerspelling Atlas: G](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/g) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [h · ASL Fingerspelling Atlas: H](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/h) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [i · ASL Fingerspelling Atlas: I](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/i) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [j · ASL Fingerspelling Atlas: J](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/j) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [k · ASL Fingerspelling Atlas: K](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/k) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [l · ASL Fingerspelling Atlas: L](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/l) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [m · ASL Fingerspelling Atlas: M](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/m) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [n · ASL Fingerspelling Atlas: N](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/n) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [o · ASL Fingerspelling Atlas: O](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/o) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [p · ASL Fingerspelling Atlas: P](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/p) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [q · ASL Fingerspelling Atlas: Q](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/q) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [r · ASL Fingerspelling Atlas: R](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/r) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [s · ASL Fingerspelling Atlas: S](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/s) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [t · ASL Fingerspelling Atlas: T](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/t) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [u · ASL Fingerspelling Atlas: U](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/u) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [v · ASL Fingerspelling Atlas: V](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/v) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [w · ASL Fingerspelling Atlas: W](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/w) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [x · ASL Fingerspelling Atlas: X](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/x) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [y · ASL Fingerspelling Atlas: Y](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/y) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| [z · ASL Fingerspelling Atlas: Z](https://github.com/loopfunder/fingerspelling-asl/tree/7db95d1433d53d4638b2afd2181c72bec281db7a/poses/z) | &#126;atlas-signer | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
