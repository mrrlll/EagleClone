"""Regenerate the bundled list of IPADIC surfaces with multiple readings."""

import argparse
import csv
import hashlib
import io
from collections import defaultdict
from pathlib import Path
import tarfile
import unicodedata

ARCHIVE_SHA256 = "b62f527d881c504576baed9c6ef6561554658b175ce6ae0096a60307e49e3523"
OUTPUT = Path(__file__).resolve().parents[1] / "crates/catalog/pdf-readings"


def generate(archive: Path) -> None:
    if hashlib.sha256(archive.read_bytes()).hexdigest() != ARCHIVE_SHA256:
        raise ValueError("Unexpected IPADIC source archive")
    readings: dict[str, set[str]] = defaultdict(set)
    with tarfile.open(archive, "r:gz") as source:
        for entry in source.getmembers():
            if not entry.isfile():
                continue
            if entry.name.endswith("/COPYING"):
                with source.extractfile(entry) as file:
                    (OUTPUT / "IPADIC-source-LICENSE").write_bytes(file.read())
            if not entry.name.endswith(".csv"):
                continue
            with io.TextIOWrapper(source.extractfile(entry), encoding="euc_jp", newline="") as file:
                for row in csv.reader(file):
                    if len(row) < 13 or row[11] in ("", "*"):
                        continue
                    surface = unicodedata.normalize("NFC", row[0])
                    if len(surface) >= 2 and any("CJK" in unicodedata.name(ch, "") for ch in surface):
                        readings[surface].add(unicodedata.normalize("NFKC", row[11]))
    data = "".join(f"{surface}\n" for surface in sorted(readings) if len(readings[surface]) > 1)
    (OUTPUT / "ambiguous-ipadic.txt").write_text(data, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    generate(parser.parse_args().archive)
