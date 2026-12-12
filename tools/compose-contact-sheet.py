#!/usr/bin/env python3
"""Stitch 4 Cycles Quality Gauntlet renders into a labeled 2x2 contact sheet PNG."""
import argparse
import os
from PIL import Image, ImageDraw, ImageFont


def load_font(size):
    candidates = [
        "/System/Library/Fonts/Helvetica.ttc",
        "/System/Library/Fonts/SFNS.ttf",
        "/Library/Fonts/Arial.ttf",
    ]
    for path in candidates:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except Exception:
                pass
    return ImageFont.load_default()


def compose(raw_dir, letter, out_png, subtitle="MACHINE-CHECKED · PENDING FLUENT DEAF SIGNER REVIEW"):
    panels = [
        (f"{letter}_hero_3q.png",     "HERO 3/4 (RADIAL)"),
        (f"{letter}_front_palm.png",  "FRONT PALM (0°)"),
        (f"{letter}_opposite_3q.png", "OPPOSITE 3/4 (ULNAR)"),
        (f"{letter}_macro_hand.png",  "MACRO HANDSHAPE DETAIL"),
    ]
    imgs = []
    for fname, label in panels:
        p = os.path.join(raw_dir, fname)
        imgs.append((Image.open(p).convert("RGB"), label))

    pw, ph = imgs[0][0].size
    header_h = 64
    gap = 8
    W = pw * 2 + gap * 3
    H = header_h + ph * 2 + gap * 3

    canvas = Image.new("RGB", (W, H), (14, 17, 24))
    draw = ImageDraw.Draw(canvas)

    font_title = load_font(24)
    font_sub = load_font(15)
    font_lbl = load_font(15)

    kind = "DIGIT" if letter.isdecimal() else "LETTER"
    draw.text((gap + 8, 12), f"ASL FINGERSPELLING · {kind} {letter}", fill=(242, 236, 224), font=font_title)
    draw.text((gap + 8, 40), subtitle, fill=(214, 176, 112), font=font_sub)

    positions = [
        (gap, header_h + gap),
        (gap * 2 + pw, header_h + gap),
        (gap, header_h + gap * 2 + ph),
        (gap * 2 + pw, header_h + gap * 2 + ph),
    ]

    for (im, label), (x, y) in zip(imgs, positions):
        canvas.paste(im, (x, y))
        # Subtle label pill top-left of each tile with exact textbbox width
        bbox = draw.textbbox((0, 0), label, font=font_lbl)
        tw = (bbox[2] - bbox[0]) + 22
        draw.rectangle([x + 12, y + 12, x + 12 + tw, y + 38], fill=(12, 15, 22))
        draw.rectangle([x + 12, y + 12, x + 12 + tw, y + 38], outline=(190, 152, 92), width=1)
        draw.text((x + 23, y + 17), label, fill=(238, 232, 220), font=font_lbl)

    os.makedirs(os.path.dirname(os.path.abspath(out_png)), exist_ok=True)
    canvas.save(out_png, "PNG")
    print(f"WROTE contact sheet {out_png} ({W}x{H})")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw-dir", required=True)
    ap.add_argument("--letter", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    compose(args.raw_dir, args.letter, args.out)
