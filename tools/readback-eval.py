#!/usr/bin/env python3
"""
Rung 3 Rendered Pixel Read-Back Evaluator using Google MediaPipe HandLandmarker (Apache-2.0).

Runs HandLandmarker on all 30 rendered views:
  5 letters (A, B, C, L, Y) x 3 cameras (front 0°, radial +30°, ulnar -30°) x 2 materials (alabaster, skin)

Outputs structured JSON with raw detection confidence, handedness, 21 image landmarks,
and 21 metric 3D world landmarks per render so tools/desk-check/jury-readback.mjs can
classify every camera view and aggregate via aggregateJuryVotes.
"""
import argparse
import json
import os
import mediapipe as mp
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision


LETTERS = list("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")
MATERIALS = ["alabaster", "skin"]
CAMERAS = ["cam_front_0", "cam_radial_p30", "cam_ulnar_m30"]


def eval_all(readback_dir, model_path, out_json, min_det_conf=0.25):
    base_options = mp_python.BaseOptions(model_asset_path=model_path)
    options = vision.HandLandmarkerOptions(
        base_options=base_options,
        running_mode=vision.RunningMode.IMAGE,
        num_hands=1,
        min_hand_detection_confidence=min_det_conf,
        min_hand_presence_confidence=min_det_conf,
        min_tracking_confidence=min_det_conf,
    )
    detector = vision.HandLandmarker.create_from_options(options)

    results = []
    summary = {m: {"detected": 0, "total": 0} for m in MATERIALS}

    for letter in LETTERS:
        for material in MATERIALS:
            for cam_id in CAMERAS:
                img_path = os.path.join(readback_dir, f"{letter}_{material}_{cam_id}.png")
                summary[material]["total"] += 1
                entry = {
                    "letter": letter,
                    "material": material,
                    "camera": cam_id,
                    "image": os.path.basename(img_path),
                    "detected": False,
                    "handedness": None,
                    "handedness_score": 0.0,
                    "hand_landmarks": None,
                    "hand_world_landmarks": None,
                }
                if not os.path.exists(img_path):
                    entry["error"] = "missing image"
                    results.append(entry)
                    continue

                mp_image = mp.Image.create_from_file(img_path)
                res = detector.detect(mp_image)
                if res.hand_landmarks and len(res.hand_landmarks) > 0:
                    summary[material]["detected"] += 1
                    entry["detected"] = True
                    if res.handedness and len(res.handedness[0]) > 0:
                        cat = res.handedness[0][0]
                        entry["handedness"] = cat.category_name
                        entry["handedness_score"] = round(float(cat.score), 4)
                    entry["hand_landmarks"] = [
                        [round(float(lm.x), 6), round(float(lm.y), 6), round(float(lm.z), 6)]
                        for lm in res.hand_landmarks[0]
                    ]
                    if res.hand_world_landmarks and len(res.hand_world_landmarks) > 0:
                        entry["hand_world_landmarks"] = [
                            [round(float(lm.x), 6), round(float(lm.y), 6), round(float(lm.z), 6)]
                            for lm in res.hand_world_landmarks[0]
                        ]
                results.append(entry)

    payload = {
        "detector": "mediapipe.tasks.vision.HandLandmarker",
        "mediapipe_version": mp.__version__,
        "model": os.path.basename(model_path),
        "model_licence": "Apache-2.0",
        "min_detection_confidence": min_det_conf,
        "summary": summary,
        "renders": results,
    }
    os.makedirs(os.path.dirname(os.path.abspath(out_json)), exist_ok=True)
    with open(out_json, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)
        f.write("\n")

    print(f"Alabaster detected: {summary['alabaster']['detected']}/{summary['alabaster']['total']}")
    print(f"Skin-tone detected: {summary['skin']['detected']}/{summary['skin']['total']}")
    print(f"Wrote {out_json}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--readback-dir", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--min-conf", type=float, default=0.25)
    args = ap.parse_args()
    eval_all(args.readback_dir, args.model, args.out, min_det_conf=args.min_conf)
