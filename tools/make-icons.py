# /// script
# requires-python = ">=3.10"
# dependencies = ["pillow==11.3.0"]
# ///
"""Make the app icons and the in-app logo from the bear.

    uv run tools/make-icons.py

Reads assets/sprites/bear.png, which sprite-tool exports from art/. Run it after
the bear changes, and commit what it writes.
"""
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SKY, EDGE = "#bfe6f5", "#4a343c"


def icon(size: int = 1024, margin: int = 100) -> Image.Image:
    """The bear's head and shoulders on a rounded square, with macOS's margin."""
    image = Image.new("RGBA", (size, size))
    draw = ImageDraw.Draw(image)
    box = (margin, margin, size - margin - 1, size - margin - 1)
    draw.rounded_rectangle(box, radius=184, fill=SKY, outline=EDGE, width=20)
    bear = Image.open(ROOT / "assets/sprites/bear.png").convert("RGBA")
    bear = bear.crop(bear.getbbox())
    scale = (size - 2 * margin - 100) // max(bear.size)
    bear = bear.resize((bear.width * scale, bear.height * scale), Image.Resampling.NEAREST)
    image.alpha_composite(bear, ((size - bear.width) // 2, (size - bear.height) // 2))
    return image


def main() -> None:
    image = icon()
    (ROOT / "assets/brand").mkdir(parents=True, exist_ok=True)
    image.crop((100, 100, 924, 924)).resize((256, 256), Image.Resampling.LANCZOS).save(ROOT / "assets/brand/logo.png")
    image.resize((512, 512), Image.Resampling.LANCZOS).save(ROOT / "build/icon.png")
    image.save(ROOT / "build/icon.icns")


if __name__ == "__main__":
    main()
