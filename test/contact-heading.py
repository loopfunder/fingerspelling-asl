"""Check the rendered title for both gallery alphabets with Pillow."""
import importlib.util
import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageDraw

root = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("sheets", root / "tools" / "compose-contact-sheet.py")
sheets = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sheets)


class Heading(unittest.TestCase):
    def test_gallery_title(self):
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp, "panel.png")
            for letter, title in (("G", "LETTER G"), ("0", "DIGIT 0"), ("9", "DIGIT 9")):
                with self.subTest(letter=letter):
                    for tag in ("hero_3q", "front_palm", "opposite_3q", "macro_hand"):
                        Image.new("RGB", (320, 130)).save(Path(tmp, f"{letter}_{tag}.png"))
                    sheets.compose(tmp, letter, dest)
                    with Image.open(dest) as panel:
                        actual = panel.crop((0, 0, panel.width, 38))
                    expected = Image.new("RGB", actual.size, (14, 17, 24))
                    ImageDraw.Draw(expected).text(
                        (16, 12), f"ASL FINGERSPELLING · {title}",
                        fill=(242, 236, 224), font=sheets.load_font(24),
                    )
                    self.assertTrue(actual.tobytes() == expected.tobytes())


if __name__ == "__main__":
    unittest.main()
