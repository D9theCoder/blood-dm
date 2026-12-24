"""Adds TrueType hints to the OpenMono fonts, so that DirectWrite puts their horizontal strokes on whole pixels.

    pip install ttfautohint-py
    python tools/hint-fonts.py <folder with the original fonts> assets/fonts

blood-lang.org ships the fonts without hints, which is fine for large text but leaves small text soft and uneven.
"""

import pathlib
import sys

from ttfautohint import ttfautohint

FONTS = ("OpenMono-Medium.ttf", "OpenMono-Bold.ttf")


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    source, target = map(pathlib.Path, sys.argv[1:])
    if source.resolve() == target.resolve():
        sys.exit("Give a folder with the original fonts: hints cannot be added twice.")
    for name in FONTS:
        ttfautohint(in_file=str(source / name), out_file=str(target / name), hinting_range_min=8, hinting_range_max=50, hinting_limit=200, no_info=True)
        print(target / name)


if __name__ == "__main__":
    main()
