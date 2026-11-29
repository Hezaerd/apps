# /// script
# dependencies = ["resvg-py==0.5.0"]
# ///
from pathlib import Path

from resvg_py import svg_to_bytes


ROOT = Path(__file__).resolve().parents[1]
SVG = ROOT / "assets" / "brand" / "aperture.svg"
DESTINATION = ROOT / "installer" / "Assets"
SCALES = (100, 125, 150, 200, 250, 300, 400)
TARGET_SIZES = (16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256)


def render(svg, size):
    return svg_to_bytes(svg_string=svg, width=size, height=size, skip_system_fonts=True)


def main():
    svg = SVG.read_text(encoding="utf-8")
    DESTINATION.mkdir(parents=True, exist_ok=True)

    for name, base in (("StoreLogo", 50), ("Square150x150Logo", 150), ("Square44x44Logo", 44)):
        for scale in SCALES:
            size = (base * scale + 50) // 100
            (DESTINATION / f"{name}.scale-{scale}.png").write_bytes(render(svg, size))

    for size in TARGET_SIZES:
        png = render(svg, size)
        for variant in ("", "_altform-unplated", "_altform-lightunplated"):
            name = f"Square44x44Logo.targetsize-{size}{variant}.png"
            (DESTINATION / name).write_bytes(png)


if __name__ == "__main__":
    main()
