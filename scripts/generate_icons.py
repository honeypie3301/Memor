#!/usr/bin/env python3
"""Generate monochrome sharp desktop (.ico/.png/.svg) and extension (.png/.svg) icons."""

from __future__ import annotations

import math
import os
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TAURI_ICONS = ROOT / "src-tauri" / "icons"
EXT_ICONS = ROOT / "extension" / "icons"
PUB_EXT_ICONS = ROOT / "public" / "extension" / "icons"
PUBLIC_DIR = ROOT / "public"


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
        raw.append(0)  # filter type 0
        for r, g, b, a in row:
            raw.extend((r, g, b, a))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=9)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def encode_bmp_dib(canvas: list[list[tuple[int, int, int, int]]]) -> bytes:
    """Encode an ICO-compatible 32-bit BGRA DIB (BITMAPINFOHEADER + bottom-up pixels + AND mask)."""
    h = len(canvas)
    w = len(canvas[0])
    # ICO DIB header height is 2 * h (XOR + AND mask)
    header = struct.pack("<IIIHHIIIIII", 40, w, h * 2, 1, 32, 0, w * h * 4, 0, 0, 0, 0)
    xor_bytes = bytearray()
    for y in range(h - 1, -1, -1):
        for r, g, b, a in canvas[y]:
            xor_bytes.extend((b, g, r, a))
    # AND mask: 1 bit per pixel, rows padded to 4-byte boundary
    row_bytes = ((w + 31) // 32) * 4
    and_bytes = bytearray(row_bytes * h)
    for y in range(h - 1, -1, -1):
        row_offset = (h - 1 - y) * row_bytes
        for x in range(w):
            if canvas[y][x][3] == 0:
                and_bytes[row_offset + (x // 8)] |= 1 << (7 - (x % 8))
    return header + bytes(xor_bytes) + bytes(and_bytes)


def build_ico(frames: list[tuple[int, bytes, bool]]) -> bytes:
    """Build .ico from (size, payload_bytes, is_png) tuples."""
    count = len(frames)
    header = struct.pack("<HHH", 0, 1, count)
    offset = 6 + 16 * count
    entries = bytearray()
    payloads = bytearray()
    for size, data, _is_png in frames:
        w_byte = 0 if size >= 256 else size
        h_byte = 0 if size >= 256 else size
        entries.extend(struct.pack("<BBBBHHII", w_byte, h_byte, 0, 0, 1, 32, len(data), offset))
        payloads.extend(data)
        offset += len(data)
    return header + bytes(entries) + bytes(payloads)


def point_in_segment_dist(px: float, py: float, x1: float, y1: float, x2: float, y2: float) -> float:
    dx, dy = x2 - x1, y2 - y1
    denom = dx * dx + dy * dy
    if denom == 0:
        return math.hypot(px - x1, py - y1)
    t = max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / denom))
    proj_x = x1 + t * dx
    proj_y = y1 + t * dy
    return math.hypot(px - proj_x, py - proj_y)


def render_desktop_snapped(size: int) -> list[list[tuple[int, int, int, int]]]:
    """Exact integer pixel-snapped monogram 'M' matching Folio/Redacta/Indexa Explorer icons."""
    canvas = rgba_canvas(size, (0, 0, 0, 255))
    border_col = (0x2E, 0x2E, 0x2E, 255)
    white = (255, 255, 255, 255)

    # Flush 1px border on edge pixels (margin = 0) matches Folio.exe / Redacta.exe / Indexa.exe
    draw_rect_border(canvas, 0, 0, size, size, 1, border_col)

    # Exact baseline & cap-height presets calibrated to Indexa 16/24/32 frames
    presets = {
        16: (3, 11, 13, 8, 1, 4, 11, 1, 1),
        20: (4, 14, 16, 10, 1, 5, 14, 1, 1),
        24: (5, 17, 19, 12, 1, 6, 17, 1, 1),
        32: (6, 23, 26, 16, 1, 8, 23, 2, 1),
        40: (8, 29, 33, 20, 1, 10, 29, 2, 2),
        48: (9, 35, 39, 24, 1, 12, 35, 2, 2),
        64: (13, 46, 52, 32, 2, 16, 47, 3, 2),
    }
    if size in presets:
        top_y, bot_y, bar_y, bar_w, bar_h, left_x, right_x, stem_r, serif_h = presets[size]
    else:
        top_y = round(size * 0.20)
        bot_y = round(size * 0.72)
        bar_y = round(size * 0.81)
        bar_w = round(size * 0.50)
        bar_h = max(1, round(size * 0.035))
        left_x = round(size * 0.25)
        right_x = size - 1 - left_x
        stem_r = max(1, round(size * 0.05))
        serif_h = max(1, round(size * 0.03))

    bar_x = (size - bar_w) // 2
    fill_rect(canvas, bar_x, bar_y, bar_w, bar_h, white)

    stem_l = 1 if size <= 48 else 2
    fill_rect(canvas, left_x, top_y, stem_l, bot_y - top_y + 1, white)
    fill_rect(canvas, right_x - stem_r + 1, top_y, stem_r, bot_y - top_y + 1, white)

    # Symmetric crisp V diagonals meeting cleanly above baseline
    diag_l = 1 if size <= 24 else (2 if size <= 48 else 3)
    diag_r = 1 if size <= 48 else 2
    span_y = max(1, bot_y - top_y)
    mid_left = (size // 2) - 1
    mid_right = size // 2
    l_start = left_x
    r_start = right_x - stem_r + 1
    for y in range(top_y, bot_y + 1):
        t = (y - top_y) / span_y
        xl = round(l_start + t * (mid_left - l_start))
        xr = round(r_start - t * (r_start - mid_right))
        for dx in range(diag_l):
            set_px(canvas, xl + dx, y, white)
        for dx in range(diag_r):
            set_px(canvas, xr - dx, y, white)

    # Clean hairline horizontal serifs without inner diagonal collisions
    out_pad = 1 if size <= 32 else 2
    in_pad = 1 if size <= 24 else 2
    # Left top/bottom serif
    fill_rect(canvas, max(2, left_x - out_pad), top_y, out_pad + stem_l, serif_h, white)
    fill_rect(canvas, max(2, left_x - out_pad), bot_y - serif_h + 1, out_pad + stem_l + in_pad, serif_h, white)
    # Right top/bottom serif
    fill_rect(canvas, right_x - stem_r + 1, top_y, stem_r + out_pad, serif_h, white)
    fill_rect(canvas, right_x - stem_r + 1 - in_pad, bot_y - serif_h + 1, stem_r + out_pad + in_pad, serif_h, white)

    return canvas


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


def render_desktop_supersampled(size: int) -> list[list[tuple[int, int, int, int]]]:
    """4x supersampled editorial serif 'M' monogram matching Indexa/Folio baseline (y=51..194, bar=210)."""
    ss = 4
    canvas = rgba_canvas(size, (0, 0, 0, 255))
    border_col = (0x2E, 0x2E, 0x2E)

    # Crisp vector polygons for Times-proportioned 'M' matching Indexa's y=51..194 bounds
    # Left thin stem (x=66..75), thick left diagonal (x=66..80 -> 122..135),
    # thin right diagonal (122..135 -> 173..181), thick right stem (x=173..190)
    m_polys = [
        # Top-left serif + left stem
        [(52.0, 51.0), (80.0, 51.0), (80.0, 55.0), (75.0, 55.0), (75.0, 190.0), (88.0, 190.0), (88.0, 194.0), (52.0, 194.0), (52.0, 190.0), (65.0, 190.0), (65.0, 55.0), (52.0, 55.0)],
        # Left thick diagonal (top-left outer to bottom vertex)
        [(65.0, 51.0), (80.0, 51.0), (133.0, 180.0), (125.0, 194.0)],
        # Right thin diagonal (bottom vertex to top-right inner)
        [(125.0, 194.0), (121.0, 185.0), (174.0, 51.0), (183.0, 51.0)],
        # Top-right serif + right thick stem
        [(172.0, 51.0), (204.0, 51.0), (204.0, 55.0), (190.0, 55.0), (190.0, 190.0), (204.0, 190.0), (204.0, 194.0), (160.0, 194.0), (160.0, 190.0), (173.0, 190.0), (173.0, 55.0), (172.0, 55.0)],
    ]

    def sample_256(u: float, v: float) -> tuple[int, int, int]:
        if (6.0 <= u < 250.0 and 6.0 <= v < 250.0) and not (10.0 <= u < 246.0 and 10.0 <= v < 246.0):
            return border_col
        if 66.0 <= u < 190.0 and 210.0 <= v < 220.0:
            return (255, 255, 255)
        for poly in m_polys:
            if _point_in_poly(u, v, poly):
                return (255, 255, 255)
        return (0, 0, 0)

    scale = 256.0 / size
    for y in range(size):
        for x in range(size):
            r_sum = g_sum = b_sum = 0
            for sy in range(ss):
                for sx in range(ss):
                    u = (x + (sx + 0.5) / ss) * scale
                    v = (y + (sy + 0.5) / ss) * scale
                    r, g, b = sample_256(u, v)
                    r_sum += r
                    g_sum += g
                    b_sum += b
            samples = ss * ss
            canvas[y][x] = (r_sum // samples, g_sum // samples, b_sum // samples, 255)
    return canvas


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
        # Left activity timeline ticks (3 crisp sharp horizontal bars)
        bar_x = 3 * k
        bar_w = 3 * k
        bar_h = 2 * k
        for row_y in (3 * k, 7 * k, 11 * k):
            fill_rect(canvas, bar_x, row_y, bar_w, bar_h, white)

        # Right bookmark silhouette with sharp bottom V-notch
        bm_x0 = 7 * k
        bm_x1 = 13 * k  # exclusive -> width 6*k
        bm_y0 = 3 * k
        bm_y1 = 13 * k  # exclusive -> height 10*k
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

    # 128px supersampled clean geometric match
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
  <rect width="256" height="256" fill="#000000"/>
  <rect x="6" y="6" width="244" height="244" fill="none" stroke="#2E2E2E" stroke-width="4"/>
  <path fill="#FFFFFF" d="M52 51H80L127 168L174 51H204V55H190V190H204V194H160V190H173V67L125 194L75 67V190H88V194H52V190H65V55H52Z"/>
  <rect x="66" y="210" width="124" height="10" fill="#FFFFFF"/>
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

    ico_frames: list[tuple[int, bytes, bool]] = []
    for s in (16, 20, 24, 32, 40, 48):
        c = render_desktop_snapped(s)
        ico_frames.append((s, encode_bmp_dib(c), False))
        if s == 32:
            (TAURI_ICONS / "32x32.png").write_bytes(encode_png(c))

    c64 = render_desktop_snapped(64)
    ico_frames.append((64, encode_png(c64), True))

    c128 = render_desktop_supersampled(128)
    png128 = encode_png(c128)
    ico_frames.append((128, png128, True))
    (TAURI_ICONS / "128x128.png").write_bytes(png128)

    c256 = render_desktop_supersampled(256)
    png256 = encode_png(c256)
    ico_frames.append((256, png256, True))
    (TAURI_ICONS / "128x128@2x.png").write_bytes(png256)
    (TAURI_ICONS / "icon.png").write_bytes(png256)

    (TAURI_ICONS / "icon.ico").write_bytes(build_ico(ico_frames))

    for s in (16, 32, 48, 128):
        png_data = encode_png(render_extension_icon(s))
        (EXT_ICONS / f"icon{s}.png").write_bytes(png_data)
        (PUB_EXT_ICONS / f"icon{s}.png").write_bytes(png_data)

    print("Generated desktop .ico/.png/.svg and extension PNG/SVG icons.")


if __name__ == "__main__":
    main()
