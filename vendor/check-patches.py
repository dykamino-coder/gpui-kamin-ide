#!/usr/bin/env python3
"""Rebuild every clean upstream base from pinned sources and round-trip each vendor patch.

Crate archives come from crates.io and are verified by SHA-256; Git sources are
fetched by full commit id, which verifies their content. Each base is then passed
to `vendor/regenerate-patch.py`, which generates the complete patch, applies it to
the base and requires the result to equal the vendor tree byte for byte. A
committed generated patch, a missing fix record, a wrong upstream revision or a
patch that does not reproduce the tree fails the run. `--out DIR` keeps the
generated patches for review.
"""

import argparse
import hashlib
import http.client
import io
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
REGENERATE = ROOT / "vendor" / "regenerate-patch.py"

# crates.io archives: name, version, SHA-256 from the crates.io index.
CRATES = {
    "tendril-0.5.1": "5fed54709c5b3a53d09bb1c113ea4f5ceafd1e772ddcb0030a82e1d56c087b08",
    "xml-rs-0.8.29": "e450f9b2ed1dff33c94c12589a87338689467b9c4f5d8a5710bd09a847d2c8a7",
    "gpui-0.3.0": "92c8921628e3982138048a3f759d156040a440ca299c99977a8472e4c311035c",
    "gpui_platform_windows-0.3.0": "95287a8a84146797f782a341fabb59650cb433cb24c5b02711406c3a5b30b700",
    "gpui-base-1.2.0": "96bcda5abf2e0b2489220531f5b7be364809393f5a32f2303facb7fd036c02c2",
    "gpui-component-1.2.0": "7017d5385745fa2ba3650b64a986dd20dba8a403294d9e2a23e115bbb30a9a48",
    "html5ever-0.40.1": "456a1a377e608e555d22ddab27ac0114bc7a7b4199078108e34c2aeae6c9b130",
    "markup5ever_rcdom-0.40.1+unofficial": "64206f12eb431c03d9b6f293846f8b0517578905b6c0cac266aa52f09c11ad7c",
    "resvg-0.51.0": "30b1d5d388d99fc4d575e4bb7c649638990e4468b1f4ac17ac6a92f974f96851",
    "taffy-0.16.1": "0540afe6467b1fe9ac55f748212d517f3ae349e77c00aaafb3e57095576c2c8b",
    "usvg-0.51.0": "df9fda038c83cfdaa2e872e0ca3256df6e5c31961285e316e642520c66d72074",
}

# vendor crate -> archive it starts from.
ARCHIVE_BASES = {
    "tendril": "tendril-0.5.1",
    "xml-rs": "xml-rs-0.8.29",
    "gpui": "gpui-0.3.0",
    "gpui-windows": "gpui_platform_windows-0.3.0",
    "gpui-base": "gpui-base-1.2.0",
    "gpui-component": "gpui-component-1.2.0",
    "html5ever": "html5ever-0.40.1",
    "markup5ever_rcdom": "markup5ever_rcdom-0.40.1+unofficial",
    "resvg": "resvg-0.51.0",
    "usvg": "usvg-0.51.0",
    "taffy": "taffy-0.16.1",
}
ALL = [*ARCHIVE_BASES]


def unpack(data, dest):
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        archive.extractall(dest, filter="data")


def download(url, waits=(2, 10, 30)):
    """One dropped connection must not fail a run of twenty minutes."""
    for wait in (*waits, None):
        try:
            with urllib.request.urlopen(url, timeout=120) as response:
                return response.read()
        except (OSError, http.client.HTTPException) as error:
            refused = isinstance(error, urllib.error.HTTPError) and error.code < 500 and error.code != 429
            if refused or wait is None:
                raise
            print(f"{url}: {error}; again in {wait} s", flush=True)
            time.sleep(wait)


def fetch_crate(stem, work):
    dest = work / "crates" / stem
    if dest.is_dir():
        return dest
    name, version = stem.rsplit("-", 1)
    url = f"https://static.crates.io/crates/{name}/{stem.replace('+', '%2B')}.crate"
    data = download(url)
    digest = hashlib.sha256(data).hexdigest()
    if digest != CRATES[stem]:
        raise SystemExit(f"{stem}: SHA-256 {digest} does not match the pinned {CRATES[stem]}")
    unpack(data, work / "crates")
    if not dest.is_dir():
        raise SystemExit(f"{stem}: archive did not contain {stem}/ (version {version})")
    return dest


def base_for(crate, work):
    return fetch_crate(ARCHIVE_BASES[crate], work)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("crates", nargs="*", help=f"vendor crates to check (default: {' '.join(ALL)})")
    parser.add_argument("--work", type=Path, help="reusable download/base directory")
    parser.add_argument("--out", type=Path, help="write each generated <crate>-kaminide.patch here")
    args = parser.parse_args()
    crates = args.crates or ALL
    unknown = sorted(set(crates) - set(ALL))
    if unknown:
        parser.error(f"unknown vendor crates: {', '.join(unknown)}")
    with tempfile.TemporaryDirectory(prefix="vendor-bases-") as temp:
        work = (args.work or Path(temp)).resolve()
        shutil.rmtree(work / "bases", ignore_errors=True)
        (work / "bases").mkdir(parents=True)
        scratch = work / "scratch"
        scratch.mkdir(exist_ok=True)
        failed = []
        for crate in crates:
            base = base_for(crate, work)
            mode = ["--out", str((args.out / f"{crate}-kaminide.patch").resolve())] if args.out else ["--check"]
            result = subprocess.run([sys.executable, str(REGENERATE), crate, str(base),
                                     "--scratch", str(scratch), *mode], cwd=ROOT)
            if result.returncode:
                failed.append(crate)
        if failed:
            raise SystemExit(f"Vendor patch round-trip failed: {', '.join(failed)}")


if __name__ == "__main__":
    main()
