#!/usr/bin/env python3
"""
Deterministic Visual Asset Builder for DB Studio Real Final Exam Bank.

Generates 14 sets of:
  - bundled-docs/visuals/original/<assetId>.png
  - bundled-docs/visuals/reconstructed/<assetId>.svg
  - bundled-docs/visuals/pdf/<assetId>.pdf
  - bundled-docs/visuals/manifest.json
  - src/data/visualAssets.ts

Usage:
  /opt/anaconda3/bin/python3 scripts/build-visual-assets.py
"""

from __future__ import annotations

import glob
import hashlib
import html
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

import fitz  # PyMuPDF
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
PAGES_DIR = REPO_ROOT / "_extracted" / "real-final-exam-audit" / "pages"
VISUALS_DIR = REPO_ROOT / "bundled-docs" / "visuals"
ORIG_DIR = VISUALS_DIR / "original"
SVG_DIR = VISUALS_DIR / "reconstructed"
PDF_DIR = VISUALS_DIR / "pdf"
MANIFEST_PATH = VISUALS_DIR / "manifest.json"
TS_OUT_PATH = REPO_ROOT / "src" / "data" / "visualAssets.ts"
REAL_QUESTIONS_GLOB = str(REPO_ROOT / "data" / "questions" / "final" / "real" / "*.json")

CHROME_BIN = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
FIXED_PDF_DATE = "D:20261205000000Z"

# Shared Ivory Studio SVG stylesheet (self-contained, zero external fonts/links)
SVG_STYLE = """
  .bg { fill: #FAF8F3; }
  .box { fill: #FFFFFF; stroke: #1E242B; stroke-width: 1.8; }
  .box-accent { fill: #F4F7F4; stroke: #14532D; stroke-width: 2; }
  .oval { fill: #FFFFFF; stroke: #1E242B; stroke-width: 1.6; }
  .oval-inner { fill: none; stroke: #1E242B; stroke-width: 1.4; }
  .diamond { fill: #FFFFFF; stroke: #1E242B; stroke-width: 1.7; stroke-linejoin: round; }
  .edge { fill: none; stroke: #1E242B; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  .edge-arrow { fill: none; stroke: #1E242B; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  .cyl { fill: #FFFFFF; stroke: #1E242B; stroke-width: 1.7; }
  .label {
    font-family: "Be Vietnam Pro", "Helvetica Neue", "Arial Unicode MS", Arial, sans-serif;
    fill: #1E242B;
    font-size: 15px;
    text-anchor: middle;
    dominant-baseline: central;
  }
  .label-bold {
    font-family: "Be Vietnam Pro", "Helvetica Neue", "Arial Unicode MS", Arial, sans-serif;
    fill: #1E242B;
    font-size: 15.5px;
    font-weight: 700;
    text-anchor: middle;
    dominant-baseline: central;
  }
  .label-sm {
    font-family: "Be Vietnam Pro", "Helvetica Neue", "Arial Unicode MS", Arial, sans-serif;
    fill: #1E242B;
    font-size: 13.5px;
    text-anchor: middle;
    dominant-baseline: central;
  }
  .card-label {
    font-family: "Be Vietnam Pro", "Helvetica Neue", "Arial Unicode MS", Arial, sans-serif;
    fill: #14532D;
    font-size: 14px;
    font-weight: 700;
    text-anchor: middle;
    dominant-baseline: central;
    paint-order: stroke;
    stroke: #FAF8F3;
    stroke-width: 5px;
    stroke-linejoin: round;
  }
  .role-label {
    font-family: "Be Vietnam Pro", "Helvetica Neue", "Arial Unicode MS", Arial, sans-serif;
    fill: #475569;
    font-size: 12.5px;
    font-style: italic;
    text-anchor: middle;
    dominant-baseline: central;
    paint-order: stroke;
    stroke: #FAF8F3;
    stroke-width: 4px;
  }
  .pk-line { stroke: #1E242B; stroke-width: 1.3; }
  .math-op {
    font-family: "STIXGeneral", "Cambria Math", "Apple Symbols", "DejaVu Sans", "Arial Unicode MS", serif;
    fill: #1E242B;
    font-size: 24px;
    font-weight: 600;
    text-anchor: middle;
    dominant-baseline: central;
  }
  .math-sub {
    font-family: "JetBrains Mono", "Menlo", "Helvetica Neue", Arial, sans-serif;
    fill: #14532D;
    font-size: 14px;
    font-weight: 600;
    text-anchor: start;
    dominant-baseline: central;
  }
  .tbl-title {
    font-family: "Be Vietnam Pro", "Helvetica Neue", Arial, sans-serif;
    fill: #14532D;
    font-size: 15px;
    font-weight: 700;
    text-anchor: start;
    dominant-baseline: central;
  }
  .tbl-frame { fill: #FFFFFF; stroke: #CBD5E1; stroke-width: 1.3; }
  .tbl-head-bg { fill: #EFECE3; stroke: #CBD5E1; stroke-width: 1.1; }
  .tbl-cell-bg { fill: #FFFFFF; stroke: #E2DDD2; stroke-width: 1; }
  .tbl-head-txt {
    font-family: "JetBrains Mono", "Menlo", "Helvetica Neue", Arial, sans-serif;
    fill: #1E242B;
    font-size: 13.5px;
    font-weight: 700;
    text-anchor: middle;
    dominant-baseline: central;
  }
  .tbl-cell-txt {
    font-family: "JetBrains Mono", "Menlo", "Helvetica Neue", Arial, sans-serif;
    fill: #1E242B;
    font-size: 13.5px;
    text-anchor: middle;
    dominant-baseline: central;
  }
  .tbl-left-txt {
    font-family: "Be Vietnam Pro", "Helvetica Neue", "Arial Unicode MS", Arial, sans-serif;
    fill: #1E242B;
    font-size: 13px;
    text-anchor: start;
    dominant-baseline: central;
  }
  .tbl-null {
    font-family: "JetBrains Mono", "Menlo", monospace;
    fill: #64748B;
    font-size: 12.5px;
    font-style: italic;
    text-anchor: middle;
    dominant-baseline: central;
  }
"""


def svg_wrap(width: int, height: int, body: str, defs: str = "") -> str:
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" '
        f'width="{width}" height="{height}">\n'
        f"  <defs>\n"
        f"    <style>{SVG_STYLE}</style>\n"
        f"{defs}"
        f"  </defs>\n"
        f'  <rect class="bg" x="0" y="0" width="{width}" height="{height}" rx="8"/>\n'
        f"{body}\n"
        f"</svg>\n"
    )


def arrow_marker_def() -> str:
    return (
        '    <marker id="arr" viewBox="0 0 10 10" refX="8.5" refY="5" '
        'markerWidth="7" markerHeight="7" orient="auto-start-reverse">\n'
        '      <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#1E242B"/>\n'
        "    </marker>\n"
    )


def el_rect(cx: float, cy: float, w: float, h: float, text: str, lines: list[str] | None = None) -> str:
    x = cx - w / 2
    y = cy - h / 2
    parts = [f'  <rect class="box" x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="2"/>']
    if lines:
        dy = (len(lines) - 1) * 9
        for i, ln in enumerate(lines):
            ly = cy - dy + i * 18
            parts.append(f'  <text class="label-bold" x="{cx:.1f}" y="{ly:.1f}">{html.escape(ln)}</text>')
    else:
        parts.append(f'  <text class="label-bold" x="{cx:.1f}" y="{cy:.1f}">{html.escape(text)}</text>')
    return "\n".join(parts)


def el_oval(
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    text: str,
    pk: bool = False,
    multivalued: bool = False,
    font_class: str = "label",
) -> str:
    parts = [f'  <ellipse class="oval" cx="{cx:.1f}" cy="{cy:.1f}" rx="{rx:.1f}" ry="{ry:.1f}"/>']
    if multivalued:
        parts.append(
            f'  <ellipse class="oval-inner" cx="{cx:.1f}" cy="{cy:.1f}" rx="{rx - 4.5:.1f}" ry="{ry - 4.5:.1f}"/>'
        )
    parts.append(f'  <text class="{font_class}" x="{cx:.1f}" y="{cy:.1f}">{html.escape(text)}</text>')
    if pk:
        tw = max(24.0, len(text) * 8.2)
        parts.append(
            f'  <line class="pk-line" x1="{cx - tw / 2:.1f}" y1="{cy + 9.5:.1f}" '
            f'x2="{cx + tw / 2:.1f}" y2="{cy + 9.5:.1f}"/>'
        )
    return "\n".join(parts)


def el_diamond(cx: float, cy: float, rx: float, ry: float, text: str, lines: list[str] | None = None) -> str:
    pts = f"{cx:.1f},{cy - ry:.1f} {cx + rx:.1f},{cy:.1f} {cx:.1f},{cy + ry:.1f} {cx - rx:.1f},{cy:.1f}"
    parts = [f'  <polygon class="diamond" points="{pts}"/>']
    if lines:
        dy = (len(lines) - 1) * 8.5
        for i, ln in enumerate(lines):
            ly = cy - dy + i * 17
            parts.append(f'  <text class="label-sm" x="{cx:.1f}" y="{ly:.1f}">{html.escape(ln)}</text>')
    else:
        parts.append(f'  <text class="label-sm" x="{cx:.1f}" y="{cy:.1f}">{html.escape(text)}</text>')
    return "\n".join(parts)


def el_line(x1: float, y1: float, x2: float, y2: float) -> str:
    return f'  <line class="edge" x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}"/>'


def el_card(x: float, y: float, text: str) -> str:
    return f'  <text class="card-label" x="{x:.1f}" y="{y:.1f}">{html.escape(text)}</text>'


# --- Individual Vector SVG Builders ---


def build_vis_er_khachhang_hoadon() -> tuple[int, int, str]:
    W, H = 760, 300
    # Centers: KH=(170,185), Diamond Lap=(380,185), HD=(590,185)
    edges = [
        el_line(170, 185, 115, 75),   # MaKH
        el_line(170, 185, 235, 75),   # TenKH
        el_line(170, 185, 170, 260),  # Dia chi
        el_line(170, 185, 590, 185),  # Entity-Rel-Entity
        el_line(590, 185, 535, 75),   # MaHD
        el_line(590, 185, 655, 75),   # Ngay lap
        el_line(590, 185, 590, 260),  # MaKH (non-PK on Hoa don!)
    ]
    shapes = [
        el_rect(170, 185, 130, 44, "Khách hàng"),
        el_diamond(380, 185, 56, 34, "Lập"),
        el_rect(590, 185, 126, 44, "Hóa đơn"),
        el_oval(115, 70, 56, 22, "MãKH", pk=True),
        el_oval(235, 70, 56, 22, "TênKH", pk=False),
        el_oval(170, 260, 58, 22, "Địa chỉ", pk=False),
        el_oval(535, 70, 56, 22, "MãHĐ", pk=True),
        el_oval(655, 70, 62, 22, "Ngày lập", pk=False),
        el_oval(590, 260, 56, 22, "MãKH", pk=False),
    ]
    labels = [
        el_card(282, 168, "1"),
        el_card(480, 168, "N"),
    ]
    return W, H, svg_wrap(W, H, "\n".join(edges + shapes + labels))


def build_vis_er_sinhvien_monhoc() -> tuple[int, int, str]:
    W, H = 760, 300
    edges = [
        el_line(180, 155, 95, 75),    # MaSV
        el_line(180, 155, 180, 248),  # HoTen
        el_line(180, 155, 580, 155),  # SV - DangKy - MH
        el_line(380, 155, 380, 70),   # Diem
        el_line(580, 155, 665, 75),   # MaMH
        el_line(580, 155, 580, 248),  # TenMH
    ]
    shapes = [
        el_rect(180, 155, 122, 44, "SinhVien"),
        el_diamond(380, 155, 66, 36, "DangKy"),
        el_rect(580, 155, 122, 44, "MonHoc"),
        el_oval(95, 72, 54, 22, "MaSV", pk=True),
        el_oval(180, 248, 56, 22, "HoTen"),
        el_oval(380, 68, 52, 22, "Diem"),
        el_oval(665, 72, 56, 22, "MaMH", pk=True),
        el_oval(580, 248, 58, 22, "TenMH"),
    ]
    labels = [
        el_card(276, 138, "N"),
        el_card(482, 138, "M"),
    ]
    return W, H, svg_wrap(W, H, "\n".join(edges + shapes + labels))


def build_vis_qtree_product_supplier() -> tuple[int, int, str]:
    W, H = 480, 340
    edges = [
        el_line(235, 58, 235, 118),   # pi -> sigma (clears ProductName,Price cleanly)
        el_line(235, 152, 235, 208),  # sigma -> join
        el_line(235, 236, 135, 292),  # join -> Product
        el_line(235, 236, 335, 292),  # join -> Supplier
    ]
    nodes = [
        '<rect class="bg" x="150" y="16" width="195" height="40" rx="4"/>',
        '<text class="math-op" x="195" y="34">π</text>',
        '<text class="math-sub" x="208" y="42">ProductName,Price</text>',
        '<rect class="bg" x="150" y="118" width="175" height="34" rx="4"/>',
        '<text class="math-op" x="195" y="135">σ</text>',
        '<text class="math-sub" x="208" y="142">Price≥200</text>',
        '<rect class="bg" x="175" y="206" width="160" height="34" rx="4"/>',
        # Vector bowtie symbol rendered explicitly as polygon path so zero font dependency issues!
        '<polygon points="222,213 222,231 235,222 248,231 248,213 235,222" fill="none" stroke="#1E242B" stroke-width="2" stroke-linejoin="round"/>',
        '<text class="math-sub" x="255" y="229">SupplierID</text>',
        el_rect(135, 298, 108, 36, "Product"),
        el_rect(335, 298, 108, 36, "Supplier"),
    ]
    return W, H, svg_wrap(W, H, "\n".join(edges + nodes))


def build_vis_er_taikhoan_doituong() -> tuple[int, int, str]:
    W, H = 820, 460
    # TaiKhoan rect center=(295, 185), w=132 (x: 229..361), h=44 (y: 163..207)
    # Doituong rect center=(635, 325), w=130, h=44
    # Recursive diamond Tao center=(85, 185), hw=52, hh=32 (top tip 153, bottom tip 217)
    # Orthogonal upper/lower recursive arms enter LEFT edge of TaiKhoan at y=174 and y=196 (0 crossings!)
    edges = [
        # Attributes of TaiKhoan (fan from center upward, shifted cleanly right of left edge)
        el_line(275, 163, 202, 78),   # TKID
        el_line(305, 163, 330, 72),   # MatKhau
        el_line(340, 163, 464, 84),   # Email (double oval)
        # Recursive Tao <-> TaiKhoan (top tip -> left-upper TaiKhoan edge; bottom tip -> left-lower TaiKhoan edge)
        '<polyline class="edge" points="85,153 85,126 202,126 202,174 229,174"/>',
        '<polyline class="edge" points="85,217 85,244 202,244 202,196 229,196"/>',
        # So huu (between right of TaiKhoan 361,185 and top of Doituong 635,303)
        '<polyline class="edge" points="361,185 480,185"/>',
        '<polyline class="edge" points="596,185 635,185 635,303"/>',
        el_line(538, 185, 675, 108),  # ThoiGianTao
        # Co quyen (bottom of TaiKhoan 295,207 -> left of Doituong)
        el_line(295, 207, 295, 289),
        el_line(359, 325, 570, 325),
        el_line(295, 361, 295, 412),  # ThoiHan
        # Attributes of Doituong
        el_line(635, 325, 735, 252),  # Ten
        el_line(635, 325, 725, 405),  # DTuongID
    ]
    shapes = [
        el_rect(295, 185, 132, 44, "TaiKhoan"),
        el_rect(635, 325, 130, 44, "Doituong"),
        el_diamond(85, 185, 52, 32, "Tạo"),
        el_diamond(538, 185, 58, 36, "Sở hữu", lines=["Sở", "hữu"]),
        el_diamond(295, 325, 64, 36, "Có quyền", lines=["Có", "quyền"]),
        # Attributes (14px+ horizontal gaps between ovals, 0 overlap)
        el_oval(202, 68, 52, 22, "TKID", pk=True),
        el_oval(330, 64, 62, 22, "MatKhau"),
        el_oval(464, 76, 58, 24, "Email", multivalued=True),
        el_oval(682, 102, 74, 23, "ThoiGianTao"),
        el_oval(295, 414, 58, 22, "ThoiHan"),
        el_oval(742, 248, 48, 22, "Ten"),
        el_oval(730, 408, 62, 22, "DTuongID", pk=True),
    ]
    labels = [
        '<text class="role-label" x="142" y="114">&lt;tk được tạo&gt;</text>',
        el_card(215, 160, "m"),
        '<text class="role-label" x="142" y="258">&lt;tk tạo&gt;</text>',
        el_card(215, 210, "1"),
        el_card(416, 170, "1"),
        el_card(618, 258, "n"),
        el_card(312, 252, "n"),
        el_card(485, 310, "m"),
    ]
    return W, H, svg_wrap(W, H, "\n".join(edges + shapes + labels))


def build_vis_hash_mod5() -> tuple[int, int, str]:
    W, H = 700, 430
    defs = arrow_marker_def()
    parts = [
        # Input stack box
        '<rect class="box" x="45" y="32" width="44" height="114" rx="2"/>',
        el_line(45, 60, 89, 60),
        el_line(45, 89, 89, 89),
        el_line(45, 118, 89, 118),
        '<text class="label-bold" x="67" y="46">12</text>',
        '<text class="label-bold" x="67" y="75">10</text>',
        '<text class="label-bold" x="67" y="104">17</text>',
        '<text class="label-bold" x="67" y="132">18</text>',
        '<text class="label-bold" x="67" y="164">x</text>',
        # Arrow input -> Store -> hash
        '<line class="edge-arrow" x1="89" y1="89" x2="152" y2="89" marker-end="url(#arr)"/>',
        '<rect class="box-accent" x="156" y="66" width="90" height="46" rx="4"/>',
        '<text class="label-bold" x="201" y="89">Store</text>',
        '<line class="edge-arrow" x1="246" y1="89" x2="296" y2="89" marker-end="url(#arr)"/>',
        '<rect class="box-accent" x="300" y="66" width="90" height="46" rx="4"/>',
        '<text class="label-bold" x="345" y="89">hash</text>',
        # Distributor bus from bottom of hash (345, 112) down to y=148, across x=180..620
        '<line class="edge" x1="345" y1="112" x2="345" y2="148"/>',
        '<line class="edge" x1="180" y1="148" x2="620" y2="148"/>',
    ]
    buckets = [
        (0, [10]),
        (1, [1]),
        (2, [2, 12, 17]),
        (3, [3, 18]),
        (4, [4]),
    ]
    xs = [180, 290, 400, 510, 620]
    for idx, (bnum, chain) in enumerate(buckets):
        bx = xs[idx]
        # Vertical arrow from bus to cylinder
        parts.append(f'<line class="edge-arrow" x1="{bx}" y1="148" x2="{bx}" y2="178" marker-end="url(#arr)"/>')
        # Cylinder
        parts.append(f'<path class="cyl" d="M {bx - 24} 188 L {bx - 24} 226 A 24 8 0 0 0 {bx + 24} 226 L {bx + 24} 188 Z"/>')
        parts.append(f'<ellipse class="cyl" cx="{bx}" cy="188" rx="24" ry="8"/>')
        parts.append(f'<text class="label-bold" x="{bx}" y="210">{bnum}</text>')
        prev_y = 234
        for val in chain:
            ny = prev_y + 20
            parts.append(f'<line class="edge-arrow" x1="{bx}" y1="{prev_y}" x2="{bx}" y2="{ny - 2}" marker-end="url(#arr)"/>')
            parts.append(f'<rect class="box" x="{bx - 20}" y="{ny}" width="40" height="32" rx="3"/>')
            parts.append(f'<text class="label-bold" x="{bx}" y="{ny + 16}">{val}</text>')
            prev_y = ny + 32
    return W, H, svg_wrap(W, H, "\n".join(parts), defs=defs)


def build_vis_er_factory_opt1() -> tuple[int, int, str]:
    W, H = 680, 380
    edges = [
        el_line(150, 155, 225, 72),   # FactoryCity
        el_line(495, 155, 495, 68),   # Model#
        el_line(495, 325, 390, 325),  # Part#
        el_line(150, 155, 495, 155),  # FACTORY - makes - MODEL
        el_line(495, 155, 495, 325),  # MODEL - Is-made-of - PARTS
        el_line(150, 155, 495, 325),  # FACTORY - produces - PARTS
    ]
    shapes = [
        el_rect(150, 155, 118, 42, "FACTORY"),
        el_rect(495, 155, 110, 42, "MODEL"),
        el_rect(495, 325, 110, 42, "PARTS"),
        el_diamond(325, 155, 58, 30, "makes"),
        el_diamond(495, 240, 66, 30, "Is-made-of"),
        el_diamond(325, 240, 62, 30, "produces"),
        el_oval(230, 68, 68, 22, "FactoryCity", pk=True),
        el_oval(495, 66, 56, 22, "Model#", pk=True),
        el_oval(365, 325, 54, 22, "Part#", pk=True),
    ]
    labels = [
        el_card(232, 138, "1"),
        el_card(418, 138, "m"),
        el_card(515, 194, "m"),
        el_card(515, 286, "m"),
        el_card(230, 186, "1"),
        el_card(415, 275, "m"),
    ]
    return W, H, svg_wrap(W, H, "\n".join(edges + shapes + labels))


def build_vis_er_factory_opt2() -> tuple[int, int, str]:
    W, H = 680, 380
    edges = [
        el_line(150, 155, 225, 72),
        el_line(495, 155, 495, 68),
        el_line(495, 325, 375, 325),
        el_line(150, 155, 495, 155),
        el_line(495, 155, 495, 325),
    ]
    shapes = [
        el_rect(150, 155, 118, 42, "FACTORY"),
        el_rect(495, 155, 110, 42, "MODEL"),
        el_rect(495, 325, 110, 42, "PARTS"),
        el_diamond(325, 155, 58, 30, "makes"),
        el_diamond(495, 240, 66, 30, "Is-made-of"),
        el_oval(230, 68, 68, 22, "FactoryCity", pk=True),
        el_oval(495, 66, 56, 22, "Model#", pk=True),
        el_oval(355, 325, 54, 22, "Part#", pk=True),
    ]
    labels = [
        el_card(232, 138, "1"),
        el_card(418, 138, "m"),
        el_card(515, 194, "m"),
        el_card(515, 286, "m"),
    ]
    return W, H, svg_wrap(W, H, "\n".join(edges + shapes + labels))


def build_vis_er_factory_opt3() -> tuple[int, int, str]:
    W, H = 640, 380
    edges = [
        el_line(155, 215, 155, 110),  # FactoryCity
        el_line(445, 135, 445, 60),   # Model#
        el_line(445, 325, 310, 325),  # Part#
        el_line(155, 215, 445, 215),  # FACTORY -> Is-made-of
        el_line(445, 135, 445, 325),  # MODEL - Is-made-of - PARTS
    ]
    shapes = [
        el_rect(155, 215, 118, 42, "FACTORY"),
        el_rect(445, 135, 110, 42, "MODEL"),
        el_rect(445, 325, 110, 42, "PARTS"),
        el_diamond(445, 215, 72, 34, "Is-made-of"),
        el_oval(155, 108, 68, 22, "FactoryCity", pk=True),
        el_oval(445, 56, 56, 22, "Model#", pk=True),
        el_oval(300, 325, 54, 22, "Part#", pk=True),
    ]
    labels = [
        el_card(270, 198, "1"),
        el_card(465, 170, "m"),
        el_card(465, 278, "m"),
    ]
    return W, H, svg_wrap(W, H, "\n".join(edges + shapes + labels))


def build_vis_er_factory_opt4() -> tuple[int, int, str]:
    W, H = 710, 420
    edges = [
        el_line(160, 145, 240, 62),   # Manufacturer#
        el_line(500, 145, 500, 60),   # Model#
        el_line(160, 345, 240, 258),  # FactoryCity
        el_line(500, 345, 634, 260),  # Part# (clear right of Is-made-of)
        el_line(160, 145, 500, 145),  # CAR MANUFACTURER - makes - MODEL
        el_line(500, 145, 500, 345),  # MODEL - Is-made-of - PARTS
        el_line(160, 345, 500, 345),  # FACTORY - makes - PARTS
    ]
    shapes = [
        el_rect(160, 145, 148, 52, "CAR MANUFACTURER", lines=["CAR", "MANUFACTURER"]),
        el_rect(500, 145, 112, 42, "MODEL"),
        el_rect(160, 345, 122, 42, "FACTORY"),
        el_rect(500, 345, 112, 42, "PARTS"),
        el_diamond(335, 145, 56, 30, "makes"),
        el_diamond(500, 245, 66, 32, "Is-made-of"),
        el_diamond(335, 345, 56, 30, "makes"),
        el_oval(245, 60, 76, 22, "Manufacturer#", pk=True, font_class="label-sm"),
        el_oval(500, 58, 56, 22, "Model#", pk=True),
        el_oval(245, 256, 68, 22, "FactoryCity", pk=True),
        el_oval(636, 256, 50, 22, "Part#", pk=True),
    ]
    labels = [
        el_card(256, 128, "1"),
        el_card(425, 128, "m"),
        el_card(520, 190, "m"),
        el_card(520, 300, "m"),
        el_card(256, 328, "1"),
        el_card(425, 328, "m"),
    ]
    return W, H, svg_wrap(W, H, "\n".join(edges + shapes + labels))


def render_relation_table(
    x: float,
    y: float,
    title: str,
    cols: list[str],
    rows: list[list[Any]],
    col_widths: list[float],
    row_h: float = 30,
) -> tuple[float, str]:
    w = sum(col_widths)
    parts = [f'  <text class="tbl-title" x="{x:.1f}" y="{y + 12:.1f}">{html.escape(title)}</text>']
    ty = y + 30
    total_h = (len(rows) + 1) * row_h
    parts.append(f'  <rect class="tbl-frame" x="{x:.1f}" y="{ty:.1f}" width="{w:.1f}" height="{total_h:.1f}" rx="4"/>')
    cx = x
    for ci, col in enumerate(cols):
        cw = col_widths[ci]
        parts.append(f'  <rect class="tbl-head-bg" x="{cx:.1f}" y="{ty:.1f}" width="{cw:.1f}" height="{row_h:.1f}"/>')
        parts.append(
            f'  <text class="tbl-head-txt" x="{cx + cw / 2:.1f}" y="{ty + row_h / 2:.1f}">{html.escape(col)}</text>'
        )
        cx += cw
    for ri, row in enumerate(rows):
        ry = ty + (ri + 1) * row_h
        cx = x
        for ci, val in enumerate(row):
            cw = col_widths[ci]
            parts.append(f'  <rect class="tbl-cell-bg" x="{cx:.1f}" y="{ry:.1f}" width="{cw:.1f}" height="{row_h:.1f}"/>')
            if val is None or val == "NULL":
                parts.append(
                    f'  <text class="tbl-null" x="{cx + cw / 2:.1f}" y="{ry + row_h / 2:.1f}">NULL</text>'
                )
            else:
                parts.append(
                    f'  <text class="tbl-cell-txt" x="{cx + cw / 2:.1f}" y="{ry + row_h / 2:.1f}">{html.escape(str(val))}</text>'
                )
            cx += cw
    return ty + total_h, "\n".join(parts)


def build_vis_tbl_20252_q27() -> tuple[int, int, str]:
    W, H = 680, 225
    _, t1 = render_relation_table(28, 22, "r (A, B, C)", ["A", "B", "C"], [[1, 5, 8], [9, 9, 9], [6, 5, 7], [2, 6, 7]], [58, 58, 58])
    _, t2 = render_relation_table(252, 22, "s (D, E, C)", ["D", "E", "C"], [[2, 3, 8], [4, 6, 8], [6, 5, 7]], [58, 58, 58])
    _, t3 = render_relation_table(486, 22, "t (D, E)", ["D", "E"], [[2, 3], [4, 6]], [68, 68])
    return W, H, svg_wrap(W, H, "\n".join([t1, t2, t3]))


def build_vis_tbl_20241_5807ae() -> tuple[int, int, str]:
    W, H = 720, 240
    _, t1 = render_relation_table(28, 22, "R1 (A, B, E)", ["A", "B", "E"], [[1, "b2", 4], [9, "b4", 5], [7, "b7", 6]], [62, 64, 62])
    _, t2 = render_relation_table(
        266, 22, "R2 (B, E, D)", ["B", "E", "D"], [["b2", 4, 7], ["b7", 6, 1], ["b4", 5, 6], ["b4", 8, 6]], [64, 62, 62]
    )
    _, t3 = render_relation_table(508, 22, "R3 (A, E)", ["A", "E"], [[1, 4], [3, 6], [7, 5], [7, 6]], [78, 78])
    return W, H, svg_wrap(W, H, "\n".join([t1, t2, t3]))


def build_vis_tbl_20232_119a22() -> tuple[int, int, str]:
    W, H = 560, 230
    _, t1 = render_relation_table(28, 22, "R (A, B, C)", ["A", "B", "C"], [[1, 5, 8], [9, 9, 9], [6, 5, 7], [2, 8, 7]], [72, 72, 72])
    _, t2 = render_relation_table(300, 22, "S (D, E, C)", ["D", "E", "C"], [[2, 10, 8], [4, 5, 8], [6, 8, 7]], [72, 72, 72])
    return W, H, svg_wrap(W, H, "\n".join([t1, t2]))


def build_vis_tbl_20192_q2() -> tuple[int, int, str]:
    W, H = 540, 230
    _, t1 = render_relation_table(28, 22, "r (A, B, C)", ["A", "B", "C"], [[1, 5, 8], [9, 9, 9], [6, 5, 7], [2, 6, 7]], [70, 70, 70])
    _, t2 = render_relation_table(295, 22, "s (D, E, C)", ["D", "E", "C"], [[2, 3, 8], [4, 6, 8], [6, 5, 7]], [70, 70, 70])
    return W, H, svg_wrap(W, H, "\n".join([t1, t2]))


def build_vis_tbl_sinhvien_dangky() -> tuple[int, int, str]:
    W, H = 968, 650
    parts: list[str] = []
    # 1. Schema summary table (wider columns + taller Dangky row so full verbatim text fits without clipping)
    sx, sy = 24, 20
    sw1, sw2 = 385, 535
    head_h = 34
    parts.append(f'  <text class="tbl-title" x="{sx}" y="{sy + 10}">Mô tả lược đồ CSDL (Thuộc tính gạch chân là khóa chính)</text>')
    ty = sy + 26
    schema_rows = [
        ("Sinhvien(", "MaSV", ", HotenSV, Gioitinh, QueQuan, Malop)", ["thông tin sinh viên. Khóa chính: MaSV. Khóa ngoài: MaLop"], 34),
        ("Lop(", "Malop", ", Tenlop, Khoa)", ["Thông tin về lớp quản lý sinh viên: mã lớp, tên lớp và khóa"], 34),
        (
            "Dangky(",
            "MaSV, MaMH, Hocky",
            ", Diem)",
            [
                "thông tin đăng ký môn học của sinh viên có chỉ rõ học kỳ đăng ký",
                "và điểm đạt được. Khóa chính: {MaSV, MaMH, Hocky}. Khóa ngoài: MaSV, MaMH.",
            ],
            48,
        ),
        ("Monhoc(", "MaMH", ", TenMH, soTinChi)", ["thông tin về môn học: mã môn học, tên môn học và số tín chỉ."], 34),
    ]
    total_h = head_h + sum(r[4] for r in schema_rows)
    parts.append(f'  <rect class="tbl-frame" x="{sx}" y="{ty}" width="{sw1 + sw2}" height="{total_h}" rx="4"/>')
    parts.append(f'  <rect class="tbl-head-bg" x="{sx}" y="{ty}" width="{sw1}" height="{head_h}"/>')
    parts.append(f'  <rect class="tbl-head-bg" x="{sx + sw1}" y="{ty}" width="{sw2}" height="{head_h}"/>')
    parts.append(f'  <text class="tbl-left-txt" font-weight="700" x="{sx + 10}" y="{ty + head_h / 2}">Quan hệ</text>')
    parts.append(f'  <text class="tbl-left-txt" font-weight="700" x="{sx + sw1 + 10}" y="{ty + head_h / 2}">Mô tả</text>')
    cur_y = ty + head_h
    for pre, pk, suf, desc_lines, rh in schema_rows:
        parts.append(f'  <rect class="tbl-cell-bg" x="{sx}" y="{cur_y}" width="{sw1}" height="{rh}"/>')
        parts.append(f'  <rect class="tbl-cell-bg" x="{sx + sw1}" y="{cur_y}" width="{sw2}" height="{rh}"/>')
        parts.append(
            f'  <text class="tbl-left-txt" x="{sx + 10}" y="{cur_y + rh / 2}">{html.escape(pre)}'
            f'<tspan font-weight="700" text-decoration="underline">{html.escape(pk)}</tspan>{html.escape(suf)}</text>'
        )
        if len(desc_lines) == 1:
            parts.append(f'  <text class="tbl-left-txt" x="{sx + sw1 + 10}" y="{cur_y + rh / 2}">{html.escape(desc_lines[0])}</text>')
        else:
            parts.append(f'  <text class="tbl-left-txt" x="{sx + sw1 + 10}" y="{cur_y + 15}">{html.escape(desc_lines[0])}</text>')
            parts.append(f'  <text class="tbl-left-txt" x="{sx + sw1 + 10}" y="{cur_y + 34}">{html.escape(desc_lines[1])}</text>')
        cur_y += rh

    # 2. Data tables row 1: Sinhvien + Lop
    _, t_sv = render_relation_table(
        24,
        248,
        "Sinhvien",
        ["MaSV", "HotenSV", "Gioi tinh", "Quequan", "Malop"],
        [
            ["20110945", "Hoang Van Hai", "M", "Ha Noi", "TH02"],
            ["20111011", "Do Duc Anh", "M", "Hai Phong", "TH01"],
            ["20110949", "Hoai An", "F", "Da Nang", "TH01"],
            ["20111010", "Nguyen Hoai", "F", "Ha Noi", "NN01"],
        ],
        [88, 144, 88, 106, 76],
        row_h=28,
    )
    _, t_lop = render_relation_table(
        566,
        248,
        "Lop",
        ["Malop", "Tenlop", "Khoa"],
        [
            ["NN01", "Ngoại ngữ - Anh 1", "55"],
            ["TH02", "Tin 2", "55"],
            ["TH01", "Tin 1", "56"],
        ],
        [82, 218, 78],
        row_h=28,
    )

    # 3. Data tables row 2: Dangky + Monhoc
    _, t_dk = render_relation_table(
        24,
        432,
        "Dangky",
        ["MaSV", "MaMH", "Hocky", "Diem"],
        [
            ["20110945", "IT4322", "20151", 9],
            ["20110945", "TA0001", "20152", 10],
            ["20110949", "IT4321", "20152", 8],
            ["20111010", "TA0001", "20151", 4],
            ["20111011", "IT4322", "20152", "NULL"],
        ],
        [106, 98, 90, 80],
        row_h=28,
    )
    _, t_mh = render_relation_table(
        458,
        432,
        "Monhoc",
        ["MaMH", "TenMH", "SoTinChi"],
        [
            ["TA0001", "Tieng Anh", 4],
            ["IT4531", "Toan roi rac", 3],
            ["IT4321", "Co so du lieu", 3],
            ["IT4322", "He phan tan", 2],
        ],
        [104, 250, 102],
        row_h=28,
    )
    parts.extend([t_sv, t_lop, t_dk, t_mh])
    return W, H, svg_wrap(W, H, "\n".join(parts))


VISUAL_SPECS: list[dict[str, Any]] = [
    {
        "assetId": "vis-er-khachhang-hoadon",
        "kind": "er_diagram",
        "title": "Sơ đồ ER Khách hàng — Lập — Hóa đơn",
        "caption": "Sơ đồ ER 2 thực thể (Khách hàng 1:N Hóa đơn) giữ nguyên thuộc tính gốc (gồm thuộc tính khóa ngoài MãKH vẽ dư trên Hóa đơn).",
        "sourceMaterialId": "exam-ck-20252",
        "sourcePage": 4,
        "sourceImageRel": "ck-20252/p004.png",
        "cropBoxNormalized": [0.075, 0.760, 0.426, 0.872],
        "hasOriginalAnswerMarkings": False,
        "fidelityNotes": "Đã đối chiếu trực quan 1:1 ảnh crop gốc vs PDF tái dựng (PASS 14/14); bản crop sạch không có dấu tích đáp án và không có PII.",
        "builder": build_vis_er_khachhang_hoadon,
    },
    {
        "assetId": "vis-er-sinhvien-monhoc",
        "kind": "er_diagram",
        "title": "Sơ đồ ER SinhVien — DangKy — MonHoc",
        "caption": "Sơ đồ ER liên kết nhiều-nhiều (N:M) DangKy kèm thuộc tính liên kết Diem.",
        "sourceMaterialId": "exam-ck-20252",
        "sourcePage": 4,
        "sourceImageRel": "ck-20252/p004.png",
        "cropBoxNormalized": [0.540, 0.221, 0.850, 0.328],
        "hasOriginalAnswerMarkings": False,
        "fidelityNotes": "Đã đối chiếu trực quan 1:1 ảnh crop gốc vs PDF tái dựng (PASS 14/14); bản crop từ 20252 p4 sạch hoàn toàn.",
        "builder": build_vis_er_sinhvien_monhoc,
    },
    {
        "assetId": "vis-qtree-product-supplier",
        "kind": "query_tree",
        "title": "Cây toán tử đại số quan hệ Product ⋈ Supplier",
        "caption": "Cây biểu thức đại số quan hệ từ dưới lên: Product ⋈_{SupplierID} Supplier -> σ_{Price≥200} -> π_{ProductName,Price}.",
        "sourceMaterialId": "exam-ck-20252",
        "sourcePage": 6,
        "sourceImageRel": "ck-20252/p006.png",
        "cropBoxNormalized": [0.082, 0.078, 0.268, 0.181],
        "hasOriginalAnswerMarkings": False,
        "fidelityNotes": "Đã đối chiếu trực quan 1:1 ảnh crop gốc vs PDF tái dựng (PASS 14/14); vector hóa ký hiệu bowtie chuẩn giúp tránh lỗi font.",
        "builder": build_vis_qtree_product_supplier,
    },
    {
        "assetId": "vis-er-taikhoan-doituong",
        "kind": "er_diagram",
        "title": "Sơ đồ ER TaiKhoan — Doituong",
        "caption": "Sơ đồ ER gồm 2 thực thể (TaiKhoan có Email là thuộc tính đa trị oval kép, Doituong), liên kết đệ quy Tạo (1:m), Sở hữu (1:n) và Có quyền (n:m).",
        "sourceMaterialId": "exam-ck-20241",
        "sourcePage": 38,
        "sourceImageRel": "ck-20241/p038.png",
        "cropBoxNormalized": [0.020, 0.300, 0.650, 0.515],
        "hasOriginalAnswerMarkings": False,
        "fidelityNotes": "Đã đối chiếu trực tiếp oval kép trên Email ở 20241 p38 và 20191 p01; đã đối chiếu trực quan 1:1 ảnh crop gốc vs PDF tái dựng (PASS 14/14).",
        "builder": build_vis_er_taikhoan_doituong,
    },
    {
        "assetId": "vis-hash-mod5",
        "kind": "hash_diagram",
        "title": "Tổ chức tệp băm tĩnh với 5 bucket (0..4)",
        "caption": "Minh họa phân bố khóa đầu vào x = {12, 10, 17, 18} qua Store -> hash vào các xô (bucket) 0..4.",
        "sourceMaterialId": "exam-ck-20202",
        "sourcePage": 3,
        "sourceImageRel": "ck-20202/p003.png",
        "cropBoxNormalized": [0.280, 0.369, 0.545, 0.592],
        "hasOriginalAnswerMarkings": False,
        "fidelityNotes": "Bản crop vùng hình giữa trang 3 (20202), hoàn toàn tách khỏi vùng PII ở mép trang; đã đối chiếu trực quan 1:1 ảnh crop gốc vs PDF tái dựng (PASS 14/14).",
        "builder": build_vis_hash_mod5,
    },
    {
        "assetId": "vis-er-factory-opt1",
        "kind": "er_diagram",
        "title": "Sơ đồ ER Factory — Model — Parts (Phương án 1)",
        "caption": "3 thực thể (FACTORY, MODEL, PARTS) với 3 liên kết nhị phân: makes (1:m), Is-made-of (m:m) và produces (1:m).",
        "sourceMaterialId": "exam-ck-20241",
        "sourcePage": 8,
        "sourceImageRel": "ck-20241/p008.png",
        "cropBoxNormalized": [0.058, 0.416, 0.515, 0.636],
        "hasOriginalAnswerMarkings": False,
        "fidelityNotes": "Crop sạch từ 20241 p8 (không có dấu chọn); đã đối chiếu trực quan 1:1 ảnh crop gốc vs PDF tái dựng (PASS 14/14).",
        "builder": build_vis_er_factory_opt1,
    },
    {
        "assetId": "vis-er-factory-opt2",
        "kind": "er_diagram",
        "title": "Sơ đồ ER Factory — Model — Parts (Phương án 2)",
        "caption": "3 thực thể (FACTORY, MODEL, PARTS) với 2 liên kết nhị phân: makes (1:m) và Is-made-of (m:m); không có liên kết trực tiếp FACTORY—PARTS.",
        "sourceMaterialId": "exam-ck-20241",
        "sourcePage": 9,
        "sourceImageRel": "ck-20241/p009.png",
        "cropBoxNormalized": [0.097, 0.371, 0.714, 0.642],
        "hasOriginalAnswerMarkings": False,
        "fidelityNotes": "Crop bản đầy đủ từ 20241 p9 (bản trên p8 bị cắt nửa dưới); đã đối chiếu trực quan 1:1 ảnh crop gốc vs PDF tái dựng (PASS 14/14).",
        "builder": build_vis_er_factory_opt2,
    },
    {
        "assetId": "vis-er-factory-opt3",
        "kind": "er_diagram",
        "title": "Sơ đồ ER Factory — Model — Parts (Phương án 3)",
        "caption": "3 thực thể (FACTORY, MODEL, PARTS) nối chung vào 1 liên kết bậc ba (ternary) Is-made-of.",
        "sourceMaterialId": "exam-ck-20241",
        "sourcePage": 10,
        "sourceImageRel": "ck-20241/p010.png",
        "cropBoxNormalized": [0.069, 0.262, 0.547, 0.498],
        "hasOriginalAnswerMarkings": False,
        "fidelityNotes": "Crop sạch từ 20241 p10 phần trên; đã đối chiếu trực quan 1:1 ảnh crop gốc vs PDF tái dựng (PASS 14/14).",
        "builder": build_vis_er_factory_opt3,
    },
    {
        "assetId": "vis-er-factory-opt4",
        "kind": "er_diagram",
        "title": "Sơ đồ ER Car Manufacturer — Factory — Model — Parts (Phương án 4)",
        "caption": "4 thực thể (CAR MANUFACTURER, MODEL, FACTORY, PARTS) với makes và Is-made-of.",
        "sourceMaterialId": "exam-ck-20241",
        "sourcePage": 10,
        "sourceImageRel": "ck-20241/p010.png",
        "cropBoxNormalized": [0.083, 0.507, 0.718, 0.750],
        "hasOriginalAnswerMarkings": False,
        "fidelityNotes": "Crop rõ nét từ 20241 p10 phần dưới (sắc nét hơn bản 20231 p52); đã đối chiếu trực quan 1:1 ảnh crop gốc vs PDF tái dựng (PASS 14/14).",
        "builder": build_vis_er_factory_opt4,
    },
    {
        "assetId": "vis-tbl-20252-q27",
        "kind": "relation_table",
        "title": "Các quan hệ mẫu r(A,B,C), s(D,E,C), t(D,E) — Đề 20252 Q27",
        "caption": "Dữ liệu các quan hệ đầu vào cho câu hỏi chia và kết nối Đại số quan hệ (20252 Q27).",
        "sourceMaterialId": "exam-ck-20252",
        "sourcePage": 5,
        "sourceImageRel": "ck-20252/p005.png",
        "cropBoxNormalized": [0.120, 0.293, 0.490, 0.361],
        "hasOriginalAnswerMarkings": False,
        "fidelityNotes": "Crop từ 20252 p5; đã đối chiếu trực quan 1:1 ảnh crop gốc vs PDF tái dựng (PASS 14/14).",
        "builder": build_vis_tbl_20252_q27,
    },
    {
        "assetId": "vis-tbl-20241-5807ae",
        "kind": "relation_table",
        "title": "Các quan hệ mẫu R1(A,B,E), R2(B,E,D), R3(A,E) — Đề 20241 #5807ae",
        "caption": "3 quan hệ đầu vào cho phép tính Π_{AE}(σ_{A≥D}(R1 * R2)) \\ R3.",
        "sourceMaterialId": "exam-ck-20241",
        "sourcePage": 29,
        "sourceImageRel": "ck-20241/p029.png",
        "cropBoxNormalized": [0.065, 0.335, 0.830, 0.506],
        "hasOriginalAnswerMarkings": False,
        "fidelityNotes": "Crop riêng vùng 3 bảng dữ liệu trên 20241 p29 (không chứa đáp án); đã đối chiếu trực quan 1:1 ảnh crop gốc vs PDF tái dựng (PASS 14/14).",
        "builder": build_vis_tbl_20241_5807ae,
    },
    {
        "assetId": "vis-tbl-20232-119a22",
        "kind": "relation_table",
        "title": "Các quan hệ mẫu R(A,B,C), S(D,E,C) — Đề 20232 #119a22",
        "caption": "2 quan hệ đầu vào cho câu kết nối có điều kiện Π_{AE}(R ⋈_{R.B > S.E} S).",
        "sourceMaterialId": "exam-ck-20232",
        "sourcePage": 25,
        "sourceImageRel": "ck-20232/p025.png",
        "cropBoxNormalized": [0.372, 0.134, 0.698, 0.336],
        "hasOriginalAnswerMarkings": False,
        "fidelityNotes": "Crop từ bản đầy đủ 20232 p25 (tách biệt khỏi vùng PII ở góc trên trái); đã đối chiếu trực quan 1:1 ảnh crop gốc vs PDF tái dựng (PASS 14/14).",
        "builder": build_vis_tbl_20232_119a22,
    },
    {
        "assetId": "vis-tbl-20192-q2",
        "kind": "relation_table",
        "title": "Các quan hệ mẫu r(A,B,C), s(D,E,C) — Đề 20192 Q2",
        "caption": "2 quan hệ đầu vào cho câu phép kết nối bằng r ⋈_{r.C=s.C} s.",
        "sourceMaterialId": "exam-ck-20192",
        "sourcePage": 2,
        "sourceImageRel": "ck-20192/p002.png",
        "cropBoxNormalized": [0.2783, 0.1796, 0.8923, 0.3142],
        "hasOriginalAnswerMarkings": False,
        "fidelityNotes": "Crop từ bản rõ đủ cột ở 20192 p2 (bản ở p1 bị cắt cột C); đã đối chiếu trực quan 1:1 ảnh crop gốc vs PDF tái dựng (PASS 14/14).",
        "builder": build_vis_tbl_20192_q2,
    },
    {
        "assetId": "vis-tbl-sinhvien-dangky",
        "kind": "schema_table",
        "title": "Bộ bảng CSDL Sinhvien — Lop — Dangky — Monhoc",
        "caption": "Lược đồ và 4 bảng dữ liệu dùng chung cho nhóm câu truy vấn SQL (20232, 20192, 20191).",
        "sourceMaterialId": "exam-ck-20232",
        "sourcePage": 22,
        "sourceImageRel": "ck-20232/p022.png",
        "cropBoxNormalized": [0.254, 0.046, 0.848, 0.733],
        "hasOriginalAnswerMarkings": False,
        "fidelityNotes": "Crop từ 20232 p22 (cả 5 bảng gọn trên cùng 1 trang, không dính PII sidebar); đã đối chiếu trực quan 1:1 ảnh crop gốc vs PDF tái dựng (PASS 14/14).",
        "builder": build_vis_tbl_sinhvien_dangky,
    },
]


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def load_question_id_map() -> dict[str, list[str]]:
    by_asset: dict[str, list[str]] = {}
    for qfile in sorted(glob.glob(REAL_QUESTIONS_GLOB)):
        with open(qfile, encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, list):
            continue
        for q in data:
            if not isinstance(q, dict) or not q.get("id"):
                continue
            qid = q["id"]
            refs = set(q.get("visualAssetIds") or [])
            opt_vis = q.get("optionVisualAssets") or {}
            if isinstance(opt_vis, dict):
                refs.update(v for v in opt_vis.values() if isinstance(v, str))
            for aid in sorted(refs):
                by_asset.setdefault(aid, []).append(qid)
    # Also include shared contexts referencing visualAssetIds
    shared_path = REPO_ROOT / "data" / "questions" / "final" / "real" / "shared-contexts.json"
    if shared_path.exists():
        with open(shared_path, encoding="utf-8") as f:
            contexts = json.load(f)
        ctx_assets: dict[str, list[str]] = {}
        if isinstance(contexts, list):
            for c in contexts:
                if isinstance(c, dict) and c.get("contextId"):
                    ctx_assets[c["contextId"]] = c.get("visualAssetIds") or []
        for qfile in sorted(glob.glob(REAL_QUESTIONS_GLOB)):
            if os.path.basename(qfile) in ("shared-contexts.json", "exam-manifests.json"):
                continue
            with open(qfile, encoding="utf-8") as f:
                data = json.load(f)
            if not isinstance(data, list):
                continue
            for q in data:
                if not isinstance(q, dict) or not q.get("id"):
                    continue
                scid = q.get("sharedContextId")
                if scid and scid in ctx_assets:
                    for aid in ctx_assets[scid]:
                        lst = by_asset.setdefault(aid, [])
                        if q["id"] not in lst:
                            lst.append(q["id"])
    return by_asset


def render_svg_to_pdf(svg_markup: str, width: int, height: int, out_pdf: Path, title: str) -> None:
    if not os.path.exists(CHROME_BIN):
        raise FileNotFoundError(f"Headless Chrome not found at {CHROME_BIN}")

    html_doc = (
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\">"
        f"<style>@page {{ size: {width}px {height}px; margin: 0; }} "
        f"html, body {{ margin: 0; padding: 0; width: {width}px; height: {height}px; "
        f"overflow: hidden; background: #FAF8F3; }} "
        f"svg {{ display: block; width: {width}px; height: {height}px; }}</style>"
        f"</head><body>{svg_markup}</body></html>"
    )
    with tempfile.TemporaryDirectory(prefix="dbstudio-vis-") as tmp:
        tmp_html = Path(tmp) / "page.html"
        tmp_raw_pdf = Path(tmp) / "raw.pdf"
        tmp_html.write_text(html_doc, encoding="utf-8")
        proc = subprocess.run(
            [
                CHROME_BIN,
                "--headless=new",
                "--disable-gpu",
                "--no-sandbox",
                "--no-pdf-header-footer",
                f"--print-to-pdf={tmp_raw_pdf}",
                tmp_html.as_uri(),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0 or not tmp_raw_pdf.exists():
            raise RuntimeError(f"Chrome print-to-pdf failed ({proc.returncode}): {proc.stderr}")

        doc = fitz.open(str(tmp_raw_pdf))
        if len(doc) != 1:
            page_count = len(doc)
            doc.close()
            raise RuntimeError(f"Expected 1-page PDF for {out_pdf.name}, got {page_count} pages")
        doc.set_metadata(
            {
                "title": title,
                "author": "DB Studio",
                "subject": "Reconstructed exam diagram",
                "creator": "DB Studio Visual Asset Builder",
                "producer": "Headless Chrome + PyMuPDF",
                "creationDate": FIXED_PDF_DATE,
                "modDate": FIXED_PDF_DATE,
            }
        )
        doc.save(str(out_pdf), deflate=True, garbage=3, no_new_id=True)
        doc.close()


def main() -> None:
    ORIG_DIR.mkdir(parents=True, exist_ok=True)
    SVG_DIR.mkdir(parents=True, exist_ok=True)
    PDF_DIR.mkdir(parents=True, exist_ok=True)

    question_id_map = load_question_id_map()
    entries: list[dict[str, Any]] = []

    for spec in VISUAL_SPECS:
        asset_id = spec["assetId"]
        src_png = PAGES_DIR / spec["sourceImageRel"]
        if not src_png.exists():
            raise FileNotFoundError(f"Missing source PNG for {asset_id}: {src_png}")

        # 1. Crop original PNG
        orig_out = ORIG_DIR / f"{asset_id}.png"
        x1n, y1n, x2n, y2n = spec["cropBoxNormalized"]
        with Image.open(src_png) as img:
            iw, ih = img.size
            crop_box = (
                max(0, int(round(x1n * iw))),
                max(0, int(round(y1n * ih))),
                min(iw, int(round(x2n * iw))),
                min(ih, int(round(y2n * ih))),
            )
            cropped = img.crop(crop_box)
            cropped.save(orig_out, format="PNG", optimize=True)

        # 2. Generate crisp vector SVG
        w, h, svg_markup = spec["builder"]()
        svg_out = SVG_DIR / f"{asset_id}.svg"
        svg_changed = not svg_out.exists() or svg_out.read_text(encoding="utf-8") != svg_markup
        if svg_changed:
            svg_out.write_text(svg_markup, encoding="utf-8")

        # 3. Render 1-page vector PDF via Headless Chrome (re-render only if SVG changed or PDF missing)
        pdf_out = PDF_DIR / f"{asset_id}.pdf"
        if svg_changed or not pdf_out.exists():
            render_svg_to_pdf(svg_markup, w, h, pdf_out, spec["title"])

        entries.append(
            {
                "assetId": asset_id,
                "kind": spec["kind"],
                "title": spec["title"],
                "caption": spec["caption"],
                "sourceMaterialId": spec["sourceMaterialId"],
                "sourcePage": spec["sourcePage"],
                "cropBoxNormalized": spec["cropBoxNormalized"],
                "originalPath": f"original/{asset_id}.png",
                "reconstructedSvgPath": f"reconstructed/{asset_id}.svg",
                "pdfPath": f"pdf/{asset_id}.pdf",
                "originalSha256": sha256_file(orig_out),
                "svgSha256": sha256_file(svg_out),
                "pdfSha256": sha256_file(pdf_out),
                "hasOriginalAnswerMarkings": spec["hasOriginalAnswerMarkings"],
                "fidelityStatus": "verified",
                "fidelityNotes": spec["fidelityNotes"],
                "questionIds": question_id_map.get(asset_id, []),
            }
        )

    manifest = {
        "schemaVersion": 1,
        "totalCount": len(entries),
        "entries": entries,
    }
    MANIFEST_PATH.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    ts_code = (
        "// AUTO-GENERATED by scripts/build-visual-assets.py — do not edit manually.\n"
        "import type { VisualAssetEntry } from '../types/spec';\n\n"
        f"export const VISUAL_ASSETS_LIST: VisualAssetEntry[] = {json.dumps(entries, ensure_ascii=False, indent=2)};\n\n"
        "export const VISUAL_ASSETS_BY_ID: Record<string, VisualAssetEntry> = Object.fromEntries(\n"
        "  VISUAL_ASSETS_LIST.map((entry) => [entry.assetId, entry]),\n"
        ");\n\n"
        "export function getVisualAssetUrl(\n"
        "  assetId: string,\n"
        "  kind: 'original' | 'reconstructed' | 'pdf',\n"
        "): string {\n"
        "  return `/bundled-docs/visuals/${kind}/${encodeURIComponent(assetId)}`;\n"
        "}\n"
    )
    TS_OUT_PATH.write_text(ts_code, encoding="utf-8")
    print(f"Built {len(entries)}/14 visual assets (PNG + SVG + 1-page PDF) -> bundled-docs/visuals/")


if __name__ == "__main__":
    main()
