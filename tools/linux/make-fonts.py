#!/usr/bin/env python3
"""Makes the Inter fonts for Linux in assets/fonts/linux/ from assets/fonts/InterVariable.ttf.

    python3 tools/linux/make-fonts.py

On Linux `pkg/ui` opens a font file as it is: it cannot choose a weight in a variable font, and it cannot turn on the
digits of one width. So each weight is a file of its own, and in `Inter-Digits.ttf` these digits are the usual ones.
Linux has no icon font either, and `pkg/ui` puts a letter in the place of most icons, for example "?" for the search. So
`Inter-Medium.ttf` also has the icons of `ICONS`, which `app/core/src/look.blood` names. Needs the Ubuntu packages
python3-fonttools and python3-shapely.
"""

import copy
import glob
import math
import os
import sys
from pathlib import Path

try:
    from fontTools import subset
    from fontTools.pens.ttGlyphPen import TTGlyphPen
    from fontTools.ttLib import TTFont
    from fontTools.varLib import instancer
    from shapely.geometry import LineString, Point, Polygon
    from shapely.ops import unary_union
except ImportError:
    # The package belongs to the Python of the distribution, which need not be the first one in the PATH.
    others = [p for p in sorted(glob.glob("/usr/bin/python3.[0-9]*")) if not p.endswith("-config")]
    tried = int(os.environ.get("BDM_FONT_PYTHON", "0"))
    if tried >= len(others):
        sys.exit("make-fonts.py needs python3-fonttools and python3-shapely")
    os.environ["BDM_FONT_PYTHON"] = str(tried + 1)
    os.execv(others[tried], [others[tried], *sys.argv])

FONTS = Path(__file__).resolve().parents[2] / "assets" / "fonts"
WEIGHTS = {"Medium": 500, "SemiBold": 600}
# What speeds, sizes and times are written with.
NUMBERS = [*range(0x20, 0x7F), 0xA0, 0xB7, 0x2013, 0x2014, 0x2026, 0x2212]

FIRST_ICON = 0xE000
PEN = 1.3


def stroke(*points, closed=False, pen=PEN):
    return LineString([*points, points[0]] if closed else points).buffer(pen / 2, quad_segs=6)


def gear():
    turns = [i * math.pi / 4 for i in range(8)]
    teeth = [stroke(*((8 + r * math.cos(t), 8 + r * math.sin(t)) for r in (4.9, 6.2)), pen=2.2) for t in turns]
    wheel = unary_union([Point(8, 8).buffer(5.3, quad_segs=12), *teeth])
    return unary_union([wheel.difference(wheel.buffer(-1.2)), Point(8, 8).buffer(2.6, quad_segs=12).difference(Point(8, 8).buffer(1.4, quad_segs=12))])


# Each on a square of 16 by 16, y down, with the names that `pkg/ui` has for them. New ones go at the end.
ICONS = {
    "magnifyingglass": lambda: [Point(6.8, 6.8).buffer(5.1, quad_segs=12).difference(Point(6.8, 6.8).buffer(3.8, quad_segs=12)), stroke((10.2, 10.2), (14, 14))],
    "gear": lambda: [gear()],
    "xmark": lambda: [stroke((3.2, 3.2), (12.8, 12.8)), stroke((12.8, 3.2), (3.2, 12.8))],
    "trash": lambda: [
        stroke((2.2, 4), (13.8, 4)),
        stroke((6, 4), (6, 2), (10, 2), (10, 4)),
        stroke((3.7, 4), (4.5, 14.2), (11.5, 14.2), (12.3, 4)),
        stroke((6.7, 6.8), (6.7, 11.4), pen=1.1),
        stroke((9.3, 6.8), (9.3, 11.4), pen=1.1),
    ],
    "folder": lambda: [stroke((1.6, 3), (6.2, 3), (7.9, 5), (14.4, 5), (14.4, 13.2), (1.6, 13.2), closed=True)],
    "doc": lambda: [stroke((3.2, 1.6), (9.4, 1.6), (12.8, 5), (12.8, 14.4), (3.2, 14.4), closed=True), stroke((9.2, 1.8), (9.2, 5.2), (12.6, 5.2))],
    "play.fill": lambda: [Polygon([(4.4, 2.8), (13, 8), (4.4, 13.2)]).buffer(0.8, quad_segs=6)],
    "pause.fill": lambda: [stroke((5, 3.4), (5, 12.6), pen=2.8), stroke((11, 3.4), (11, 12.6), pen=2.8)],
    "checkmark": lambda: [stroke((2.4, 8.6), (6.2, 12.4), (13.6, 4.2), pen=1.5)],
    "line.3.horizontal": lambda: [stroke((1.8, y), (14.2, y)) for y in (3.4, 8, 12.6)],
    "text.alignleft": lambda: [stroke((1.8, y), (x, y)) for x, y in ((14.2, 3.4), (9.4, 8), (12, 12.6))],
    "exclamationmark.triangle": lambda: [
        stroke((8, 1.9), (14.8, 13.8), (1.2, 13.8), closed=True),
        stroke((8, 6.4), (8, 9.6)),
        Point(8, 11.8).buffer(0.85, quad_segs=6),
    ],
    "chevron.down": lambda: [stroke((2.6, 5.4), (8, 10.8), (13.4, 5.4), pen=1.7)],
    "chevron.right": lambda: [stroke((5.4, 2.6), (10.8, 8), (5.4, 13.4), pen=1.7)],
}


def add_icons(font):
    """Puts the icons at U+E000 and on. Each is as wide as its size, with its middle at the middle of a line."""
    em = font["head"].unitsPerEm
    line = font["hhea"]
    middle = (line.ascent + line.descent) / 2
    order = font.getGlyphOrder()
    for number, (name, parts) in enumerate(ICONS.items()):
        shape = unary_union(parts()).simplify(0.01)
        pen = TTGlyphPen(None)
        for part in getattr(shape, "geoms", [shape]):
            for ring, wanted in [(part.exterior, True), *((inner, False) for inner in part.interiors)]:
                # y turns over, so a ring that goes with the clock here goes against it there.
                points = list(ring.coords)[:-1]
                if ring.is_ccw != wanted:
                    points.reverse()
                spots = [(round(x * em / 16), round(middle + (8 - y) * em / 16)) for x, y in points]
                pen.moveTo(spots[0])
                for spot in spots[1:]:
                    pen.lineTo(spot)
                pen.closePath()
        glyph = f"icon.{name}"
        order = [*order, glyph]
        font["glyf"][glyph] = pen.glyph()
        font["hmtx"][glyph] = (em, 0)
        for cmap in font["cmap"].tables:
            if cmap.isUnicode():
                cmap.cmap[FIRST_ICON + number] = glyph
    font.setGlyphOrder(order)
    for glyph in order[-len(ICONS):]:
        shape = font["glyf"][glyph]
        shape.recalcBounds(font["glyf"])
        font["hmtx"][glyph] = (em, shape.xMin)
    return font


def named(font, style):
    for record in list(font["name"].names):
        if record.nameID in (1, 3, 4, 6, 16, 17, 25):
            font["name"].removeNames(nameID=record.nameID)
    for number, text in ((1, f"Inter {style}"), (2, "Regular"), (3, f"blood-dm Inter {style}"), (4, f"Inter {style}"), (6, f"Inter-{style}")):
        font["name"].setName(text, number, 3, 1, 0x409)
    return font


def wide_digits(font):
    """Gives every digit the glyph of the feature `tnum`."""
    table = font["GSUB"].table
    swaps = {}
    for record in table.FeatureList.FeatureRecord:
        if record.FeatureTag != "tnum":
            continue
        for index in record.Feature.LookupListIndex:
            for part in table.LookupList.Lookup[index].SubTable:
                swaps.update(getattr(part, "ExtSubTable", part).mapping)
    for cmap in font["cmap"].tables:
        for code, glyph in cmap.cmap.items():
            cmap.cmap[code] = swaps.get(glyph, glyph)
    options = subset.Options(layout_features=[], name_IDs=["*"], notdef_outline=True)
    cutter = subset.Subsetter(options)
    cutter.populate(unicodes=NUMBERS)
    cutter.subset(font)
    return font


def main():
    target = FONTS / "linux"
    target.mkdir(exist_ok=True)
    source = TTFont(FONTS / "InterVariable.ttf", recalcTimestamp=False)
    for style, weight in WEIGHTS.items():
        one = instancer.instantiateVariableFont(copy.deepcopy(source), {"wght": weight, "opsz": 14})
        if style == "Medium":
            named(wide_digits(copy.deepcopy(one)), "Digits").save(target / "Inter-Digits.ttf")
            add_icons(one)
        named(one, style).save(target / f"Inter-{style}.ttf")
    for file in sorted(target.iterdir()):
        print(file.relative_to(FONTS.parents[1]), file.stat().st_size)


if __name__ == "__main__":
    main()
