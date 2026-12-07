#!/usr/bin/env python3
"""Inventory and inspect all course materials under materials/ without modifying originals."""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime
import hashlib
import os
from pathlib import Path
import sys
import unicodedata

import zipfile
import xml.etree.ElementTree as ET

try:
    import fitz  # PyMuPDF
except ImportError:
    fitz = None

try:
    from PIL import Image
except ImportError:
    Image = None


IGNORED_FILENAMES = {".DS_Store", "Thumbs.db", "desktop.ini"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".tiff"}
TEXT_THRESHOLD_CHARS = 40


@dataclass
class MaterialRecord:
    rel_path: str
    rel_path_nfc: str
    name_nfc: str
    ext: str
    size_bytes: int
    sha256: str
    category: str
    subcategory: str
    media_type: str
    page_count: int | None
    text_pages: int | None
    image_only_pages: int | None
    avg_chars_per_page: float | None
    image_dimensions: str | None
    readable: bool
    error: str | None
    status: str


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def classify_material(rel_nfc: str, ext: str) -> tuple[str, str]:
    lower = rel_nfc.lower()
    name = Path(rel_nfc).name.lower()

    if "tài liệu trắc nghiệm tham khảo" in lower:
        return "practice_mcq", "online_mcq_collection"

    if "slide lý thuyết" in lower:
        if "thầy khang" in lower:
            return "slide", "slide_thay_khang"
        return "slide", "slide_it3090_hust"

    if "đề gki lý thuyết" in lower:
        if ext in IMAGE_EXTS:
            return "midterm_exam", "theory_midterm_image"
        return "midterm_exam", "theory_midterm"

    if "đề cuối kì lý thuyết" in lower:
        if ext in IMAGE_EXTS:
            return "final_exam", "theory_final_image"
        return "final_exam", "theory_final"

    if ext in IMAGE_EXTS:
        if "giữa kì" in name or "giua ki" in name:
            return "image", "lab_midterm_image"
        return "image", "lab_exam_image"

    if "tài liệu lab/hướng dẫn thực hành" in lower:
        return "lab", "lab_guide"

    if "tài liệu lab/đáp án tham khảo" in lower:
        return "lab_solution", "lab_reference_solution"

    if "tài liệu lab/datasets" in lower or ext == ".bak":
        return "dataset", "lab_database_backup"

    if "đề bài các buổi lab" in lower:
        if name.startswith("it3090_lab"):
            return "lab", "lab_slide"
        return "lab", "lab_exercise"

    if "đề thi cki lab" in lower:
        if name.startswith("ql"):
            return "dataset", "lab_schema_dataset"
        if "giữa kì" in name or "giua ki" in name:
            return "midterm_exam", "lab_midterm"
        if "thi thực hành" in name or "exam_grade" in name:
            return "lab", "lab_final_exam"
        return "lab", "lab_other"

    return "other", "uncategorized"


def inspect_pdf(path: Path) -> tuple[bool, int | None, int | None, int | None, float | None, str, str | None]:
    if fitz is None:
        return False, None, None, None, None, "pdf_uninspected", "PyMuPDF (fitz) unavailable in current Python"

    try:
        doc = fitz.open(path)
    except Exception as exc:
        return False, None, None, None, None, "unreadable_pdf", f"{type(exc).__name__}: {exc}"

    try:
        total_pages = len(doc)
        if total_pages == 0:
            return False, 0, 0, 0, 0.0, "unreadable_pdf", "PDF has 0 pages"

        text_pages = 0
        image_only_pages = 0
        large_image_with_text_pages = 0
        total_chars = 0

        for page in doc:
            txt = page.get_text("text").strip()
            n_chars = len(txt)
            total_chars += n_chars
            imgs = page.get_images(full=False)

            has_large_image = False
            if imgs:
                page_area = max(page.rect.width * page.rect.height, 1.0)
                for img in imgs:
                    xref = img[0]
                    for rect in page.get_image_rects(xref):
                        if (rect.width * rect.height) / page_area >= 0.45:
                            has_large_image = True
                            break
                    if has_large_image:
                        break

            if n_chars >= TEXT_THRESHOLD_CHARS:
                text_pages += 1
                if has_large_image:
                    large_image_with_text_pages += 1
            else:
                if imgs or n_chars == 0:
                    image_only_pages += 1

        avg_chars = total_chars / total_pages

        if text_pages == 0:
            media_type = "pdf_scan"
        elif image_only_pages > 0 or large_image_with_text_pages > 0:
            media_type = "pdf_mixed"
        else:
            media_type = "pdf_text"

        return True, total_pages, text_pages, image_only_pages, avg_chars, media_type, None
    except Exception as exc:
        return False, None, None, None, None, "unreadable_pdf", f"{type(exc).__name__}: {exc}"
    finally:
        doc.close()


def inspect_image(path: Path) -> tuple[bool, str | None, str | None]:
    if Image is None:
        return True, None, "Pillow unavailable; dimension check skipped"
    try:
        with Image.open(path) as img:
            img.verify()
        with Image.open(path) as img:
            dims = f"{img.width}x{img.height} ({img.format})"
        return True, dims, None
    except Exception as exc:
        return False, None, f"{type(exc).__name__}: {exc}"


def format_size(size_bytes: int) -> str:
    if size_bytes < 1024:
        return f"{size_bytes} B"
    if size_bytes < 1024 * 1024:
        return f"{size_bytes / 1024:.1f} KB"
    return f"{size_bytes / (1024 * 1024):.2f} MB"


def inspect_docx(path: Path) -> tuple[bool, int | None, str | None]:
    try:
        with zipfile.ZipFile(path, "r") as zf:
            root = ET.fromstring(zf.read("word/document.xml"))
            ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
            paras = [p for p in root.findall(".//w:p", ns) if any(t.text for t in p.findall(".//w:t", ns))]
        return True, len(paras), None
    except Exception as exc:
        return False, None, f"{type(exc).__name__}: {exc}"


def inspect_text_file(path: Path) -> tuple[bool, int | None, str | None]:
    raw = path.read_bytes()
    for enc in ("utf-8-sig", "utf-8", "cp1258", "latin-1"):
        try:
            txt = raw.decode(enc)
            return True, len(txt.splitlines()), None
        except UnicodeDecodeError:
            continue
    return False, None, "Unable to decode text file"


def inspect_bak(path: Path) -> tuple[bool, str | None]:
    header = path.read_bytes()[:4]
    if header == b"TAPE":
        return True, "SQL Server MTF backup (TAPE)"
    return True, "Binary database backup"


def scan_materials(materials_dir: Path, repo_root: Path) -> tuple[list[MaterialRecord], list[str]]:
    records: list[MaterialRecord] = []
    ignored_files: list[str] = []

    all_paths: list[Path] = []
    for dirpath, _dirnames, filenames in os.walk(materials_dir, followlinks=True):
        for fname in filenames:
            all_paths.append(Path(dirpath) / fname)
    all_paths.sort()
    for path in all_paths:
        rel_path = path.relative_to(repo_root).as_posix()
        rel_nfc = unicodedata.normalize("NFC", rel_path)
        name_nfc = unicodedata.normalize("NFC", path.name)

        if path.name in IGNORED_FILENAMES or any(part.startswith("._") for part in path.parts):
            ignored_files.append(rel_nfc)
            continue

        ext = path.suffix.lower()
        size_bytes = path.stat().st_size
        digest = sha256_file(path)
        category, subcategory = classify_material(rel_nfc, ext)

        page_count = None
        text_pages = None
        image_only_pages = None
        avg_chars = None
        dims = None
        readable = True
        error = None

        if ext == ".pdf":
            readable, page_count, text_pages, image_only_pages, avg_chars, media_type, error = inspect_pdf(path)
            if not readable:
                status = "unreadable"
            elif media_type == "pdf_scan":
                status = "inventoried_needs_ocr"
            elif media_type == "pdf_mixed":
                status = "inventoried_needs_hybrid_review"
            else:
                status = "inventoried_text_ready"
        elif ext in IMAGE_EXTS:
            readable, dims, error = inspect_image(path)
            media_type = "image_raster" if readable else "unreadable_image"
            status = "inventoried_needs_ocr" if readable else "unreadable"
        elif ext == ".docx":
            readable, para_cnt, error = inspect_docx(path)
            media_type = "docx_text" if readable else "unreadable_docx"
            dims = f"{para_cnt} paras" if para_cnt is not None else None
            status = "inventoried_text_ready" if readable else "unreadable"
        elif ext in {".sql", ".txt"}:
            readable, line_cnt, error = inspect_text_file(path)
            media_type = f"text_{ext.lstrip('.')}" if readable else "unreadable_text"
            dims = f"{line_cnt} lines" if line_cnt is not None else None
            status = "inventoried_text_ready" if readable else "unreadable"
        elif ext == ".bak":
            readable, bak_desc = inspect_bak(path)
            media_type = "mssql_bak"
            dims = bak_desc
            status = "inventoried_pending_inspection"
        else:
            media_type = f"other_{ext.lstrip('.') or 'unknown'}"
            status = "inventoried_other"

        records.append(
            MaterialRecord(
                rel_path=rel_path,
                rel_path_nfc=rel_nfc,
                name_nfc=name_nfc,
                ext=ext,
                size_bytes=size_bytes,
                sha256=digest,
                category=category,
                subcategory=subcategory,
                media_type=media_type,
                page_count=page_count,
                text_pages=text_pages,
                image_only_pages=image_only_pages,
                avg_chars_per_page=avg_chars,
                image_dimensions=dims,
                readable=readable,
                error=error,
                status=status,
            )
        )

    return records, ignored_files


def render_markdown(
    records: list[MaterialRecord],
    ignored_files: list[str],
    python_exec: str,
) -> str:
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    total_files = len(records)
    total_size = sum(r.size_bytes for r in records)
    pdf_records = [r for r in records if r.ext == ".pdf"]
    total_pages = sum(r.page_count or 0 for r in pdf_records)
    unreadable = [r for r in records if not r.readable]

    by_hash: dict[str, list[MaterialRecord]] = defaultdict(list)
    for r in records:
        by_hash[r.sha256].append(r)
    duplicates = {h: grp for h, grp in by_hash.items() if len(grp) > 1}

    cat_counts = Counter(r.category for r in records)
    media_counts = Counter(r.media_type for r in records)
    status_counts = Counter(r.status for r in records)

    lines: list[str] = [
        "# MATERIAL INVENTORY",
        "",
        f"- Generated at: `{now_str}`",
        f"- Script: `scripts/inventory_materials.py`",
        f"- Python runtime: `{python_exec}` (PyMuPDF: `{fitz.__version__ if fitz else 'N/A'}`, Pillow: `{Image.__version__ if Image else 'N/A'}`)",
        "- Source policy: Read-only scan of `materials/`; original files unmodified.",
        "- Path normalization note: macOS filesystem stores paths in NFD; table paths are normalized to NFC for readability.",
        "",
        "## 1. Summary",
        "",
        f"- **Valid material files**: `{total_files}` (plus `{len(ignored_files)}` system metadata files such as `.DS_Store` ignored)",
        f"- **Total size**: `{format_size(total_size)}`",
        f"- **PDF files**: `{len(pdf_records)}` (`{total_pages}` total pages)",
        f"- **Raster image files**: `{sum(1 for r in records if r.ext in IMAGE_EXTS)}`",
        f"- **Unreadable / errored files**: `{len(unreadable)}`",
        f"- **Exact content duplicate groups (SHA-256)**: `{len(duplicates)}`",
        "",
        "### By Category",
        "",
        "| Category | Count |",
        "| --- | ---: |",
    ]
    for cat, cnt in sorted(cat_counts.items()):
        lines.append(f"| `{cat}` | {cnt} |")

    lines.extend([
        "",
        "### By Media Type",
        "",
        "| Media Type | Count |",
        "| --- | ---: |",
    ])
    for mtype, cnt in sorted(media_counts.items()):
        lines.append(f"| `{mtype}` | {cnt} |")

    lines.extend([
        "",
        "### By Processing Status",
        "",
        "| Status | Count |",
        "| --- | ---: |",
    ])
    for st, cnt in sorted(status_counts.items()):
        lines.append(f"| `{st}` | {cnt} |")

    lines.extend([
        "",
        "## 2. Duplicate Content Check (SHA-256)",
        "",
    ])
    if not duplicates:
        lines.append("No exact byte-for-byte duplicate files detected.")
    else:
        for digest, grp in duplicates.items():
            lines.append(f"- SHA-256 `{digest[:12]}...`:")
            for item in grp:
                lines.append(f"  - `{item.rel_path_nfc}`")

    lines.extend([
        "",
        "## 3. Unreadable / Errored Files",
        "",
    ])
    if not unreadable:
        lines.append("All valid material files opened cleanly without read errors.")
    else:
        for r in unreadable:
            lines.append(f"- `{r.rel_path_nfc}`: `{r.error}`")

    lines.extend([
        "",
        "## 4. Full Material Catalog",
        "",
        "| # | Relative Path (NFC) | Category | Subcategory | Type | Pages (Text/ImgOnly) | Size | SHA-256 (12) | Status |",
        "| ---: | --- | --- | --- | --- | --- | ---: | --- | --- |",
    ])

    for idx, r in enumerate(records, start=1):
        if r.ext == ".pdf" and r.page_count is not None:
            pages_col = f"{r.page_count} ({r.text_pages}/{r.image_only_pages})"
        elif r.image_dimensions:
            pages_col = r.image_dimensions
        else:
            pages_col = "-"
        lines.append(
            f"| {idx} | `{r.rel_path_nfc}` | `{r.category}` | `{r.subcategory}` | `{r.media_type}` | "
            f"{pages_col} | {format_size(r.size_bytes)} | `{r.sha256[:12]}` | `{r.status}` |"
        )

    lines.extend([
        "",
        "## 5. Ignored OS Metadata Files",
        "",
    ])
    for p in ignored_files:
        lines.append(f"- `{p}`")

    lines.append("")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Inventory materials/ into docs/MATERIAL_INVENTORY.md")
    parser.add_argument("--materials-dir", default="materials", help="Path to materials directory")
    parser.add_argument("--output", default="docs/MATERIAL_INVENTORY.md", help="Output markdown file path")
    args = parser.parse_args()

    repo_root = Path.cwd()
    materials_dir = Path(os.path.normpath(str(repo_root / args.materials_dir)))
    output_path = Path(os.path.normpath(str(repo_root / args.output)))

    if not materials_dir.is_dir():
        print(f"ERROR: materials directory not found: {materials_dir}", file=sys.stderr)
        return 1

    records, ignored_files = scan_materials(materials_dir, repo_root)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    md = render_markdown(records, ignored_files, sys.executable)
    output_path.write_text(md, encoding="utf-8")

    total_pages = sum(r.page_count or 0 for r in records if r.ext == ".pdf")
    unreadable_cnt = sum(1 for r in records if not r.readable)
    print(
        f"Inventory written to {output_path.relative_to(repo_root)}: "
        f"{len(records)} materials ({len(ignored_files)} OS metadata ignored), "
        f"{total_pages} PDF pages, {unreadable_cnt} unreadable."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
