#!/usr/bin/env python3
"""Cross-platform deterministic archive helper for DB Studio release packaging."""

import argparse
import os
import shutil
import stat
import sys
import tarfile
import zipfile


def extract_node_runtime(archive_path: str, target_id: str, out_dir: str) -> None:
    os.makedirs(out_dir, exist_ok=True)
    is_win = target_id.startswith("windows-")
    bin_suffix = "/node.exe" if is_win else "/bin/node"
    out_bin_name = "node.exe" if is_win else "node"
    found_bin = False
    found_license = False

    if archive_path.endswith(".zip"):
        with zipfile.ZipFile(archive_path, "r") as zf:
            for info in zf.infolist():
                norm = info.filename.replace("\\", "/")
                if norm.endswith(bin_suffix) and not info.is_dir():
                    dest = os.path.join(out_dir, out_bin_name)
                    with zf.open(info, "r") as src, open(dest, "wb") as dst:
                        shutil.copyfileobj(src, dst)
                    found_bin = True
                elif norm.endswith("/LICENSE") and norm.count("/") == 1 and not info.is_dir():
                    dest = os.path.join(out_dir, "NODE_LICENSE.txt")
                    with zf.open(info, "r") as src, open(dest, "wb") as dst:
                        shutil.copyfileobj(src, dst)
                    found_license = True
    else:
        mode = "r:xz" if archive_path.endswith(".tar.xz") else "r:gz"
        with tarfile.open(archive_path, mode) as tf:
            for member in tf.getmembers():
                norm = member.name.lstrip("./").replace("\\", "/")
                if norm.endswith(bin_suffix) and member.isfile():
                    dest = os.path.join(out_dir, out_bin_name)
                    fobj = tf.extractfile(member)
                    if fobj is None:
                        continue
                    with fobj, open(dest, "wb") as dst:
                        shutil.copyfileobj(fobj, dst)
                    os.chmod(dest, 0o755)
                    found_bin = True
                elif norm.endswith("/LICENSE") and norm.count("/") == 1 and member.isfile():
                    dest = os.path.join(out_dir, "NODE_LICENSE.txt")
                    fobj = tf.extractfile(member)
                    if fobj is None:
                        continue
                    with fobj, open(dest, "wb") as dst:
                        shutil.copyfileobj(fobj, dst)
                    os.chmod(dest, 0o644)
                    found_license = True

    if not found_bin or not found_license:
        raise RuntimeError(
            f"Failed to locate runtime binary ({found_bin}) or LICENSE ({found_license}) in {archive_path}"
        )


def create_zip_from_dir(source_dir: str, zip_path: str, root_folder_name: str) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(zip_path)), exist_ok=True)
    if os.path.exists(zip_path):
        os.remove(zip_path)

    entries = []
    for cur_root, dirs, files in os.walk(source_dir):
        dirs[:] = sorted(d for d in dirs if d != "__pycache__" and d != ".DS_Store")
        for fname in sorted(files):
            if fname == ".DS_Store":
                continue
            full_path = os.path.join(cur_root, fname)
            rel_path = os.path.relpath(full_path, source_dir).replace(os.sep, "/")
            entries.append((full_path, f"{root_folder_name}/{rel_path}"))

    entries.sort(key=lambda pair: pair[1])

    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for full_path, arc_name in entries:
            is_exec = (
                arc_name.endswith("/runtime/node")
                or arc_name.endswith("/Start-DB-Studio.command")
                or arc_name.endswith("/Start-DB-Studio.sh")
                or os.access(full_path, os.X_OK)
            )
            mode = 0o100755 if is_exec else 0o100644
            info = zipfile.ZipInfo(arc_name, date_time=(2026, 12, 3, 0, 0, 0))
            info.create_system = 3  # Unix external_attr compatibility
            info.external_attr = (mode & 0xFFFF) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            with open(full_path, "rb") as f:
                zf.writestr(info, f.read())


def list_zip_entries(zip_path: str) -> None:
    with zipfile.ZipFile(zip_path, "r") as zf:
        for info in zf.infolist():
            perm = (info.external_attr >> 16) & 0o777
            print(f"{perm:04o}\t{info.file_size}\t{info.filename}")


def main() -> int:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_ext = sub.add_parser("extract-node")
    p_ext.add_argument("--archive", required=True)
    p_ext.add_argument("--target", required=True)
    p_ext.add_argument("--out-dir", required=True)

    p_zip = sub.add_parser("make-zip")
    p_zip.add_argument("--source-dir", required=True)
    p_zip.add_argument("--zip-path", required=True)
    p_zip.add_argument("--root-name", required=True)

    p_list = sub.add_parser("list-zip")
    p_list.add_argument("--zip-path", required=True)

    args = parser.parse_args()
    if args.cmd == "extract-node":
        extract_node_runtime(args.archive, args.target, args.out_dir)
    elif args.cmd == "make-zip":
        create_zip_from_dir(args.source_dir, args.zip_path, args.root_name)
    elif args.cmd == "list-zip":
        list_zip_entries(args.zip_path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
