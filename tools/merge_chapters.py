#!/usr/bin/env python3
"""Merge manga/comic chapters into one file for the Kindle (KOReader).

  PDF chapters         ->  one .pdf   (uses pdfunite, no re-encoding)
  CBZ/ZIP/image folders ->  one .cbz   (pages are copied as they are, not re-compressed)

Chapters are put in natural order: chapter 2 comes before chapter 10.
Your original files are never changed or deleted, and an existing output
file is never overwritten.

Examples:
  merge_chapters.py one-piece-1-10.pdf  ch1.pdf ch2.pdf ch3.pdf
  merge_chapters.py one-piece-vol1.cbz  ~/Downloads/one-piece/        (a folder of chapters)
  merge_chapters.py --dry-run out.pdf ~/Downloads/one-piece/*.pdf     (only print the order)
"""
import argparse
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"}
ARCHIVE_EXT = {".cbz", ".zip"}


def natural_key(text):
    """'ch10' sorts after 'ch2' (plain string sorting would put it before)."""
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", str(text))]


def has_images(folder):
    return any(p.is_file() and p.suffix.lower() in IMAGE_EXT for p in folder.iterdir())


def expand(path):
    """Turn what the user gave us into an ordered list of chapters."""
    path = Path(path)
    if path.is_file():
        return [path]
    if path.is_dir():
        if has_images(path):
            return [path]  # this folder is one chapter
        out = []
        for child in sorted(path.iterdir(), key=lambda p: natural_key(p.name)):
            if child.name.startswith("."):
                continue
            if child.is_dir() or child.suffix.lower() in ARCHIVE_EXT | {".pdf"}:
                out.extend(expand(child))
        return out
    sys.exit(f"Not found: {path}")


def kind(path):
    if path.is_dir():
        return "images"
    ext = path.suffix.lower()
    if ext == ".pdf":
        return "pdf"
    if ext in ARCHIVE_EXT:
        return "images"
    sys.exit(f"Unsupported file (need .pdf, .cbz, .zip or a folder of images): {path}")


def merge_pdf(chapters, out):
    if not shutil.which("pdfunite"):
        sys.exit("pdfunite not found. Install it with: sudo apt install poppler-utils")
    subprocess.run(["pdfunite", *map(str, chapters), str(out)], check=True)


def merge_cbz(chapters, out):
    width = max(3, len(str(len(chapters))))
    total = 0
    # ZIP_STORED: images are already compressed, so storing is faster and keeps them bit-identical.
    with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as dst:
        for i, chapter in enumerate(chapters, 1):
            n = 0
            if chapter.is_dir():
                pages = [(p.name, p.read_bytes) for p in sorted(
                    (p for p in chapter.iterdir() if p.suffix.lower() in IMAGE_EXT),
                    key=lambda p: natural_key(p.name))]
                for name, read in pages:
                    n += 1
                    dst.writestr(f"c{i:0{width}d}_p{n:04d}{Path(name).suffix.lower()}", read())
            else:
                with zipfile.ZipFile(chapter) as src:
                    names = sorted((x for x in src.namelist()
                                    if Path(x).suffix.lower() in IMAGE_EXT and "__MACOSX" not in x),
                                   key=natural_key)
                    for name in names:
                        n += 1
                        dst.writestr(f"c{i:0{width}d}_p{n:04d}{Path(name).suffix.lower()}", src.read(name))
            print(f"  chapter {i}: {chapter.name} ({n} pages)")
            total += n
    print(f"  total: {total} pages")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("output", help="output file, ending in .pdf or .cbz")
    ap.add_argument("inputs", nargs="+", help="chapter files, or a folder that holds the chapters")
    ap.add_argument("--dry-run", action="store_true", help="show the chapter order and stop")
    a = ap.parse_args()

    out = Path(a.output)
    if out.suffix.lower() not in {".pdf", ".cbz"}:
        sys.exit("Output must end in .pdf or .cbz")
    if out.exists():
        sys.exit(f"{out} already exists. I never overwrite files; pick another name.")

    chapters = []
    for item in a.inputs:
        chapters.extend(expand(item))
    # If the shell already sorted a glob alphabetically ("ch10" before "ch2"), fix the order.
    if len(a.inputs) > 1:
        chapters.sort(key=lambda p: natural_key(p.name))
    if not chapters:
        sys.exit("No chapters found.")

    kinds = {kind(c) for c in chapters}
    if len(kinds) > 1:
        sys.exit("Mixed PDF and image chapters can't be merged together. Merge them separately.")
    want = "pdf" if kinds == {"pdf"} else "images"
    if (want == "pdf") != (out.suffix.lower() == ".pdf"):
        sys.exit("PDF chapters need a .pdf output; CBZ/ZIP/image chapters need a .cbz output.")
    if out.resolve() in {c.resolve() for c in chapters}:
        sys.exit("Output is one of the inputs.")

    print(f"{len(chapters)} chapters, in this order:")
    for i, c in enumerate(chapters, 1):
        print(f"  {i:3d}. {c.name}")
    if a.dry_run:
        return

    print(f"Writing {out} ...")
    try:
        merge_pdf(chapters, out) if want == "pdf" else merge_cbz(chapters, out)
    except BaseException:
        out.unlink(missing_ok=True)  # never leave a half-written file behind
        raise
    print(f"Done: {out} ({out.stat().st_size / 1048576:.1f} MB)")


if __name__ == "__main__":
    main()
