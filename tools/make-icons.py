#!/usr/bin/env python3
"""Draws the blood-dm mark and writes every icon file from it. Needs Pillow.

  assets/blood-dm.ico               the icon in Windows sizes
  system/win32/c/blood-dm-icon.lib  the same icon as a resource file (.res), which the linker puts into the programs
  extension/icons/*.png             the icons of the browser extension
  assets/linux/hicolor/             the icon for the menus of Linux, as an icon theme has it
  system/linux/desktop/c/icons_linux.c  the same pictures for the tray and the window on Linux, which need no theme

`package.blood` takes no .res file. The linker looks at the content, not at the name, so .lib works.
"""

import io
import math
import struct
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
WINDOWS = [16, 20, 24, 32, 40, 48, 64, 128, 256]
EXTENSION = [16, 32, 48, 128]
LINUX = [16, 22, 24, 32, 48, 64, 128, 256]
LINUX_BUILT_IN = [16, 22, 24, 32, 48, 64]
FINE = 16


def gradient(size, top, bottom, y0, y1):
    column = Image.new("RGB", (1, size))
    for y in range(size):
        part = min(max((y - y0) / (y1 - y0), 0.0), 1.0)
        column.putpixel((0, y), tuple(round(a + (b - a) * part) for a, b in zip(top, bottom)))
    return column.resize((size, size))


def drop(mid, top, bottom, half):
    """A circle, and two lines from the tip that touch it."""
    center = bottom - half
    reach = center - top
    side = math.acos(half / reach)
    points = [(mid, top)]
    for i in range(181):
        turn = side + (2 * math.pi - 2 * side) * i / 180
        points.append((mid + half * math.sin(turn), center - half * math.cos(turn)))
    return points


def mark(n):
    small = n <= 32
    size = n * FINE

    def px(part, least=0.0, whole=True):
        """A part of the icon, on whole pixels where the eye sees the edge."""
        v = max(part * n, least)
        return (round(v) if whole else v) * FINE

    mid = size / 2
    image = Image.new("RGBA", (size, size))

    tile = Image.new("L", (size, size))
    ImageDraw.Draw(tile).rounded_rectangle((0, 0, size - 1, size - 1), px(0.21, whole=False), fill=255)
    rim = px(0.009, 1.0, whole=False)
    inner = Image.new("L", (size, size))
    ImageDraw.Draw(inner).rounded_rectangle((rim, rim, size - 1 - rim, size - 1 - rim), px(0.21, whole=False) - rim, fill=255)
    image.paste(Image.new("RGB", (size, size), (0x2C, 0x24, 0x27)), mask=tile)
    image.paste(gradient(size, (0x1D, 0x18, 0x1A), (0x0E, 0x0B, 0x0C), 0, size), mask=inner)

    tray = px(0.09 if small else 0.045, 1.0)
    low = size - px(0.07 if small else 0.125, 1.0)
    top = px(0.06 if small else 0.125)
    bottom = low - tray - px(0.045 if small else 0.05, 1.0)
    half = px(0.29 if small else 0.235, whole=False)

    shape = Image.new("L", (size, size))
    ImageDraw.Draw(shape).polygon(drop(mid, top, bottom, half), fill=255)
    image.paste(gradient(size, (0xE0, 0x38, 0x52), (0xA5, 0x16, 0x2F), top, bottom), mask=shape)
    if not small:
        # The light on the upper edges: what the drop loses when it moves down a little.
        light = ImageChops.subtract(shape, ImageChops.offset(shape, 0, round(px(0.014, 1.0, whole=False))))
        fade = gradient(size, (255, 255, 255), (0, 0, 0), top + (bottom - top) * 0.3, top + (bottom - top) * 0.75).convert("L")
        image.paste(Image.new("RGB", (size, size), (0xFF, 0x61, 0x76)), mask=ImageChops.multiply(light, fade))

    white = Image.new("L", (size, size))
    pen = ImageDraw.Draw(white)
    # An even width around the middle of an even icon has sharp edges.
    stroke = max(2 * round(n * (0.085 if small else 0.045) / 2), 2) * FINE
    if n <= 20:
        stroke = 2 * FINE
    tip = bottom - (bottom - top) * (0.13 if small else 0.17)
    start = top + (bottom - top) * (0.36 if small else 0.40)
    start = round(start / FINE) * FINE
    arm = px(0.165 if small else 0.125, whole=False)
    pen.rectangle((mid - stroke / 2, start, mid + stroke / 2 - 1, tip - stroke * 0.7), fill=255)
    across = stroke / math.sqrt(2)
    head = [(mid, tip), (mid + arm, tip - arm)]
    if n > 24:
        head += [(mid + arm - across, tip - arm - across), (mid, tip - 2 * across), (mid - arm + across, tip - arm - across)]
    pen.polygon([*head, (mid - arm, tip - arm)], fill=255)
    wide = round(half / FINE) * FINE
    pen.rounded_rectangle((mid - wide, low - tray, mid + wide - 1, low - 1), tray * 0.3, fill=255)
    image.paste(Image.new("RGB", (size, size), (0xF6, 0xF0, 0xF0)), mask=white)

    image.putalpha(tile)
    return image.resize((n, n), Image.Resampling.BOX)


def png(image):
    out = io.BytesIO()
    image.save(out, "PNG", optimize=True)
    return out.getvalue()


def resource(kind, name, data):
    head = struct.pack("<HHHHIHHII", 0xFFFF, kind, 0xFFFF, name, 0, 0x1010, 0x0409, 0, 0)
    out = struct.pack("<II", len(data), 8 + len(head)) + head + data
    return out + bytes(-len(out) % 4)


def built_in(sizes):
    """The pictures as C, one number 0xAARRGGBB for each pixel."""
    lines = ["/* Written by tools/make-icons.py. */", "", '#include "bus_linux.h"', ""]
    for n in sizes:
        data = mark(n).tobytes()
        pixels = [f"0x{data[i + 3]:02x}{data[i]:02x}{data[i + 1]:02x}{data[i + 2]:02x}," for i in range(0, len(data), 4)]
        lines.append(f"static const uint32_t bdm_icon_{n}[] = {{")
        lines += ["    " + " ".join(pixels[at:at + 10]) for at in range(0, len(pixels), 10)]
        lines += ["};", ""]
    lines.append("const bdm_picture bdm_linux_desktop_icons[] = {")
    lines += [f"    {{{n}, bdm_icon_{n}}}," for n in sizes]
    lines += ["};", "const size_t bdm_linux_desktop_icon_count = sizeof(bdm_linux_desktop_icons) / sizeof(bdm_linux_desktop_icons[0]);", ""]
    return "\n".join(lines)


def main():
    pictures = {n: png(mark(n)) for n in sorted({*WINDOWS, *EXTENSION, *LINUX})}
    for n in EXTENSION:
        (ROOT / "extension" / "icons" / f"{n}.png").write_bytes(pictures[n])

    for n in LINUX:
        folder = ROOT / "assets" / "linux" / "hicolor" / f"{n}x{n}" / "apps"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "blood-dm.png").write_bytes(pictures[n])
    (ROOT / "system" / "linux" / "desktop" / "c" / "icons_linux.c").write_text(built_in(LINUX_BUILT_IN), encoding="utf-8", newline="\n")

    head = struct.pack("<HHH", 0, 1, len(WINDOWS))
    at = len(head) + 16 * len(WINDOWS)
    entries, group = b"", head
    for i, n in enumerate(WINDOWS, 1):
        size = len(pictures[n])
        common = struct.pack("<BBBBHHI", n % 256, n % 256, 0, 0, 1, 32, size)
        entries += common + struct.pack("<I", at)
        group += common + struct.pack("<H", i)
        at += size
    (ROOT / "assets" / "blood-dm.ico").write_bytes(head + entries + b"".join(pictures[n] for n in WINDOWS))

    icon, icon_group = 3, 14
    res = struct.pack("<IIHHHHIHHII", 0, 32, 0xFFFF, 0, 0xFFFF, 0, 0, 0, 0, 0, 0)
    for i, n in enumerate(WINDOWS, 1):
        res += resource(icon, i, pictures[n])
    res += resource(icon_group, 1, group)
    (ROOT / "system" / "win32" / "c" / "blood-dm-icon.lib").write_bytes(res)


if __name__ == "__main__":
    main()
