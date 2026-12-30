#!/usr/bin/env python3
"""Generate monochrome desktop (.ico/.png/.svg) and extension (.png/.svg) icons matching Indexa/Folio/Quota specs."""

from __future__ import annotations

import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TAURI_ICONS = ROOT / "src-tauri" / "icons"
EXT_ICONS = ROOT / "extension" / "icons"
PUB_EXT_ICONS = ROOT / "public" / "extension" / "icons"
PUBLIC_DIR = ROOT / "public"

# Exact Indexa/Folio icon specs:
# (size, border_px, inset_px, top_y, bot_y, bar_w, bar_h, bar_y)
ICON_SPECS = (
    (16, 1, 0, 3, 11, 8, 1, 13),
    (20, 1, 0, 4, 14, 10, 1, 16),
    (24, 1, 0, 5, 17, 12, 1, 20),
    (32, 1, 0, 6, 23, 16, 2, 26),
    (40, 1, 0, 8, 29, 20, 2, 33),
    (48, 1, 1, 9, 36, 24, 2, 39),
    (64, 1, 1, 13, 48, 32, 3, 52),
    (128, 2, 2, 25, 96, 62, 5, 105),
    (256, 4, 4, 51, 193, 124, 10, 210),
)

# Classic Times New Roman 'M' in 256x256 canonical coordinates, flush within x=[66..190] (bar_w=124) and y=[51..193].
M_POLYS = [
    # Left thin stem + top-left & bottom-left serifs
    [
        (66.0, 51.0),
        (92.0, 51.0),
        (92.0, 56.0),
        (86.0, 56.0),
        (86.0, 188.0),
        (98.0, 188.0),
        (98.0, 193.0),
        (66.0, 193.0),
        (66.0, 188.0),
        (77.0, 188.0),
        (77.0, 56.0),
        (66.0, 56.0),
    ],
    # Left thick diagonal stroke
    [
        (76.0, 51.0),
        (92.0, 51.0),
        (134.0, 176.0),
        (127.0, 193.0),
        (122.0, 193.0),
    ],
    # Right thin diagonal stroke
    [
        (124.0, 193.0),
        (121.0, 181.0),
        (166.0, 51.0),
        (175.0, 51.0),
        (131.0, 193.0),
    ],
    # Right thick stem + top-right & bottom-right serifs
    [
        (165.0, 51.0),
        (190.0, 51.0),
        (190.0, 56.0),
        (181.0, 56.0),
        (181.0, 188.0),
        (190.0, 188.0),
        (190.0, 193.0),
        (156.0, 193.0),
        (156.0, 188.0),
        (166.0, 188.0),
        (166.0, 56.0),
        (165.0, 56.0),
    ],
]


def _point_in_poly(px: float, py: float, poly: list[tuple[float, float]]) -> bool:
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if ((yi > py) != (yj > py)) and (px < (xj - xi) * (py - yi) / ((yj - yi) or 1e-9) + xi):
            inside = not inside
        j = i
    return inside


def _render_desktop_lum(spec: tuple[int, int, int, int, int, int, int, int]) -> bytes:
    sz, border, inset, top_y, bot_y, bar_w, bar_h, bar_y = spec
    buf = bytearray(sz * sz)

    def fill(x0: int, y0: int, x1: int, y1: int, val: int) -> None:
        xa = max(0, x0)
        xb = min(sz - 1, x1)
        ya = max(0, y0)
        yb = min(sz - 1, y1)
        for yy in range(ya, yb + 1):
            base = yy * sz
            for xx in range(xa, xb + 1):
                buf[base + xx] = val

    # Exact #2E2E2E border frame matching Indexa/Folio/Quota
    fill(inset, inset, sz - 1 - inset, sz - 1 - inset, 46)
    fill(inset + border, inset + border, sz - 1 - inset - border, sz - 1 - inset - border, 0)

    # Smooth 8x8 supersampled 'M' fitted tightly into [cx - bar_w/2 .. cx + bar_w/2] x [top_y .. bot_y + 1]
    cx = sz / 2.0
    gx0 = cx - bar_w / 2.0
    gx1 = cx + bar_w / 2.0
    gy0 = float(top_y)
    gy1 = float(bot_y + 1)

    ss = 8 if sz <= 64 else 4
    total_samples = ss * ss
    inv_gw = 124.0 / max(1.0, gx1 - gx0)
    inv_gh = 142.0 / max(1.0, gy1 - gy0)

    y_min = max(0, top_y - 1)
    y_max = min(sz - 1, bot_y + 1)
    x_min = max(0, int(gx0) - 1)
    x_max = min(sz - 1, int(gx1) + 1)

    for y in range(y_min, y_max + 1):
        row_off = y * sz
        for x in range(x_min, x_max + 1):
            hits = 0
            for sy in range(ss):
                py = y + (sy + 0.5) / ss
                if py < gy0 or py > gy1:
                    continue
                v = 51.0 + (py - gy0) * inv_gh
                for sx in range(ss):
                    px = x + (sx + 0.5) / ss
                    if px < gx0 or px > gx1:
                        continue
                    u = 66.0 + (px - gx0) * inv_gw
                    for poly in M_POLYS:
                        if _point_in_poly(u, v, poly):
                            hits += 1
                            break
            if hits:
                val = round(255 * hits / total_samples)
                if val > buf[row_off + x]:
                    buf[row_off + x] = val

    # Crisp pixel-snapped white underline bar matching Indexa/Folio/Quota
    bx0 = (sz // 2) - (bar_w // 2)
    fill(bx0, bar_y, bx0 + bar_w - 1, bar_y + bar_h - 1, 255)
    return bytes(buf)


def encode_png_rgb_lum(size: int, lum: bytes) -> bytes:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    raw = bytearray()
    for y in range(size):
        raw.append(0)
        for v in lum[y * size : (y + 1) * size]:
            raw.extend((v, v, v))
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")


def encode_bmp_dib_lum(size: int, lum: bytes) -> bytes:
    xor_size = size * size * 4
    and_row = ((size + 31) // 32) * 4
    and_size = and_row * size
    header = struct.pack("<IIIHHIIIIII", 40, size, size * 2, 1, 32, 0, xor_size + and_size, 0, 0, 0, 0)
    xor = bytearray(xor_size)
    p = 0
    for y in range(size - 1, -1, -1):
        base = y * size
        for x in range(size):
            v = lum[base + x]
            xor[p] = v
            xor[p + 1] = v
            xor[p + 2] = v
            xor[p + 3] = 255
            p += 4
    return header + bytes(xor) + bytes(and_size)


def pack_ico(entries: list[tuple[int, bytes]]) -> bytes:
    header = struct.pack("<HHH", 0, 1, len(entries))
    offset = 6 + 16 * len(entries)
    dirs: list[bytes] = []
    blobs: list[bytes] = []
    for sz, blob in entries:
        dim = 0 if sz >= 256 else sz
        dirs.append(struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(blob), offset))
        blobs.append(blob)
        offset += len(blob)
    return header + b"".join(dirs) + b"".join(blobs)


def rgba_canvas(size: int, bg=(0, 0, 0, 255)) -> list[list[tuple[int, int, int, int]]]:
    return [[bg for _ in range(size)] for _ in range(size)]


def set_px(canvas, x: int, y: int, color: tuple[int, int, int, int]) -> None:
    h = len(canvas)
    w = len(canvas[0]) if h else 0
    if 0 <= x < w and 0 <= y < h:
        canvas[y][x] = color


def fill_rect(canvas, x0: int, y0: int, w: int, h: int, color: tuple[int, int, int, int]) -> None:
    for y in range(y0, y0 + h):
        for x in range(x0, x0 + w):
            set_px(canvas, x, y, color)


def draw_rect_border(canvas, x0: int, y0: int, w: int, h: int, thickness: int, color: tuple[int, int, int, int]) -> None:
    fill_rect(canvas, x0, y0, w, thickness, color)
    fill_rect(canvas, x0, y0 + h - thickness, w, thickness, color)
    fill_rect(canvas, x0, y0, thickness, h, color)
    fill_rect(canvas, x0 + w - thickness, y0, thickness, h, color)


def encode_png(canvas: list[list[tuple[int, int, int, int]]]) -> bytes:
    h = len(canvas)
    w = len(canvas[0])
    raw = bytearray()
    for row in canvas:
        raw.append(0)
        for r, g, b, a in row:
            raw.extend((r, g, b, a))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=9)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def render_extension_icon(size: int) -> list[list[tuple[int, int, int, int]]]:
    """Crisp geometric monochrome extension icon: activity ledger bars + sharp notched bookmark."""
    canvas = rgba_canvas(size, (0, 0, 0, 255))
    border_col = (0x2E, 0x2E, 0x2E, 255)
    white = (255, 255, 255, 255)

    border_t = 1 if size <= 48 else 2
    border_m = 0 if size <= 48 else 3
    draw_rect_border(canvas, border_m, border_m, size - 2 * border_m, size - 2 * border_m, border_t, border_col)

    if size in (16, 32, 48):
        k = size // 16
        bar_x = 3 * k
        bar_w = 3 * k
        bar_h = 2 * k
        for row_y in (3 * k, 7 * k, 11 * k):
            fill_rect(canvas, bar_x, row_y, bar_w, bar_h, white)

        bm_x0 = 7 * k
        bm_x1 = 13 * k
        bm_y0 = 3 * k
        bm_y1 = 13 * k
        mid_x = (bm_x0 + bm_x1 - 1) / 2.0
        notch_depth = 3 * k
        for y in range(bm_y0, bm_y1):
            for x in range(bm_x0, bm_x1):
                dist_from_center = abs(x - mid_x)
                half_span = (bm_x1 - bm_x0 - 1) / 2.0
                notch_y = (bm_y1 - 1 - notch_depth) + notch_depth * (dist_from_center / max(1.0, half_span))
                if y <= notch_y + 0.15:
                    set_px(canvas, x, y, white)
        return canvas

    ss = 4
    scale = 16.0 / size
    for y in range(size):
        for x in range(size):
            hit = 0
            for sy in range(ss):
                for sx in range(ss):
                    u = (x + (sx + 0.5) / ss) * scale
                    v = (y + (sy + 0.5) / ss) * scale
                    in_bar = (3.0 <= u <= 6.0) and (
                        (3.0 <= v <= 5.0) or (7.0 <= v <= 9.0) or (11.0 <= v <= 13.0)
                    )
                    in_bm = False
                    if 7.2 <= u <= 12.8 and 3.0 <= v <= 13.0:
                        mid = 10.0
                        half = 2.8
                        notch_v = 10.0 + 3.0 * (abs(u - mid) / half)
                        if v <= notch_v:
                            in_bm = True
                    if in_bar or in_bm:
                        hit += 1
            if hit > 0:
                val = round(255 * hit / (ss * ss))
                canvas[y][x] = (val, val, val, 255)
    return canvas


def write_svg_assets() -> None:
    desktop_svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <rect width="256" height="256" fill="#000000" />
  <rect x="6" y="6" width="244" height="244" fill="none" stroke="#2E2E2E" stroke-width="4" />
  <path
    fill="#FFFFFF"
    d="M66 51H92L127 156L166 51H190V56H181V188H190V193H156V188H166V74L129 193H123L86 74V188H98V193H66V188H77V56H66Z"
  />
  <rect x="66" y="210" width="124" height="10" fill="#FFFFFF" />
</svg>
"""
    ext_svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" shape-rendering="crispEdges">
  <rect width="128" height="128" fill="#000000"/>
  <rect x="3" y="3" width="122" height="122" fill="none" stroke="#2E2E2E" stroke-width="2"/>
  <rect x="24" y="24" width="24" height="16" fill="#FFFFFF"/>
  <rect x="24" y="56" width="24" height="16" fill="#FFFFFF"/>
  <rect x="24" y="88" width="24" height="16" fill="#FFFFFF"/>
  <polygon points="58,24 102,24 102,104 80,80 58,104" fill="#FFFFFF"/>
</svg>
"""
    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)
    TAURI_ICONS.mkdir(parents=True, exist_ok=True)
    EXT_ICONS.mkdir(parents=True, exist_ok=True)
    PUB_EXT_ICONS.mkdir(parents=True, exist_ok=True)

    (PUBLIC_DIR / "favicon.svg").write_text(desktop_svg, encoding="utf-8")
    (TAURI_ICONS / "icon.svg").write_text(desktop_svg, encoding="utf-8")
    (EXT_ICONS / "icon.svg").write_text(ext_svg, encoding="utf-8")
    (PUB_EXT_ICONS / "icon.svg").write_text(ext_svg, encoding="utf-8")


def main() -> None:
    write_svg_assets()

    ico_entries: list[tuple[int, bytes]] = []
    for spec in ICON_SPECS:
        sz = spec[0]
        lum = _render_desktop_lum(spec)
        if sz == 32:
            (TAURI_ICONS / "32x32.png").write_bytes(encode_png_rgb_lum(sz, lum))
        elif sz == 128:
            (TAURI_ICONS / "128x128.png").write_bytes(encode_png_rgb_lum(sz, lum))
        elif sz == 256:
            png256 = encode_png_rgb_lum(sz, lum)
            (TAURI_ICONS / "128x128@2x.png").write_bytes(png256)
            (TAURI_ICONS / "icon.png").write_bytes(png256)

        if sz <= 48:
            ico_entries.append((sz, encode_bmp_dib_lum(sz, lum)))
        else:
            ico_entries.append((sz, encode_png_rgb_lum(sz, lum)))

    ico_bytes = pack_ico(ico_entries)
    (TAURI_ICONS / "icon.ico").write_bytes(ico_bytes)
    (PUBLIC_DIR / "favicon.ico").write_bytes(ico_bytes)

    for s in (16, 32, 48, 128):
        png_data = encode_png(render_extension_icon(s))
        (EXT_ICONS / f"icon{s}.png").write_bytes(png_data)
        (PUB_EXT_ICONS / f"icon{s}.png").write_bytes(png_data)

    print("Generated sister-app matched desktop .ico/.png/.svg and extension PNG/SVG icons.")


if __name__ == "__main__":
    main()
