"""Check added convention debt; duplicate warnings are advisory.

Usage: python scripts/check_conventions.py [base=origin/main] [--head HEAD]
Checks committed trees, using their merge base (the same range as CI).
Clippy owns environment access, debug macros and console output checks.
Engine paths are English only for public extraction. Check added lines only.
"""

import argparse
from collections import defaultdict
import difflib
from pathlib import Path
import re
import subprocess
import sys


sys.path.insert(0, str(Path(__file__).resolve().parent))
from html_source_inventory import texts, PREFIX
from html_guard_paths import logical_path, normalize
from git_blobs import read_blob
from bridge_wire_gate import wire_debt
from mcp_revision_gate import revision_literals
from shell_ui_gate import shell_ui_debt


def git(*args):
    return subprocess.check_output(["git", "-C", str(REPO), *args])


def tree_sources(revision):
    """Use phase identities so a crate move does not reset inherited debt."""
    return {name: normalize(text) for name, text in texts(REPO, revision).items()}


def convention_diff(base, head, old, now):
    """Preserve other crates/vendor; diff engine files by stable phase identity."""
    skip = False
    for line in git("diff", "-U0", f"{base}..{head}", "--", "crates", "vendor").decode(
            "utf-8", "replace").splitlines():
        if line.startswith("diff --git "):
            names = line.split()[2:4]
            skip = any(logical_path(name[2:]).startswith(PREFIX) for name in names)
        if not skip:
            yield line
    for name in sorted(old.keys() | now.keys()):
        if old.get(name) == now.get(name):
            continue
        yield from difflib.unified_diff(old.get(name, "").splitlines(),
                                        now.get(name, "").splitlines(),
                                        fromfile="a/" + name, tofile="b/" + name, n=0)


RULES = [
    ("font facts layer: phase or platform dependency", r"^(?!\s*//).*(?:crate::(?:document|dom|style|layout|text|paint|svg|render)|\bgpui)::", r"^crates/html/src/font_facts/"),
    ("layout image layer: paint dependency", r"^(?!\s*//).*crate::paint::background::", r"^crates/html/src/layout/"),
    ("style image facts: painter or resolver dependency", r"^(?!\s*//).*crate::(?:paint|resources::(?:images|css_images))::", r"^crates/html/src/style/"),
    ("image CPU layer: reverse dependency", r"^(?!\s*//).*(?:crate::(?:style|layout|paint|render)|\bgpui)::", r"^crates/html/src/(resources/images|color|css_syntax)/"),
    ("CSS image layer: reverse dependency", r"^(?!\s*//).*(?:crate::(?:layout|paint|render)|\bgpui)::", r"^crates/html/src/resources/css_images/"),
    ("1 explicit state: new thread_local!", r"\bthread_local!\s*\{", r"^crates/html/src/"),
    ("1 explicit state: new static Mutex/RwLock", r"\bstatic\s+\w+\s*:\s*[^=]*\b(Mutex|RwLock|OnceLock<\s*Mutex)", r"^crates/html/src/"),
    ("3 side channel: kamin-* attribute/tag", r'"kamin-[a-z-]+"', r"^crates/html/src/(?!.*tests?\.rs)(?!resources/svg_document/clip/ids\.rs)"),
    ("4 multi-frame layout: window.refresh()", r"\bwindow\.refresh\(\)", r"^crates/html/src/(layout|render)/"),
    ("4 multi-frame layout: request_animation_frame", r"\brequest_animation_frame\s*\(", r"^crates/html/src/(layout|text|paint)/"),
    # The escaped words say in Russian: measured, rolled back (two forms), we tried.
    ("5 journal in comment", r"//.*(\u0417\u0410\u041C\u0415\u0420\u0415\u041D|\u041E\u0422\u041A\u0410\u0427\u0415\u041D|\u041E\u0422\u041A\u0410\u0422\u0418\u041B|\u041F\u0420\u041E\u0411\u041E\u0412\u0410\u041B\u0418|\bv\d{2,3}\b|scout-|\((?:0[1-9]|[12]\d|3[01])\.(?:0[1-9]|1[0-2])\b)", r"\.rs$"),
    ("5 placeholder header", r"//!.*split out to keep", r"\.rs$"),
    ("5 out-of-repo reference", r"//.*(target/scout|agents[\\/]|kaminide-private)", r"\.rs$"),
    # A method ban cannot distinguish valid partial comparisons from unwraps.
    ("7 panic on NaN", r"partial_cmp\([^)]*\)\s*\.unwrap\(\)", r"\.rs$"),
]

# Engine paths that move to the public engine repository, where no Russian text is
# allowed. Vendor patch files repeat vendor lines and are checked through those.
ENGINE_TEXT = re.compile(
    r"^(?:crates/(?:html|html-style|heap|font-facts|alloc|engine-bench)/"
    r"|vendor/(?:gpui|gpui-windows|gpui-base|taffy|html5ever|markup5ever_rcdom|tendril|xml-rs|resvg|usvg)/"
    r"|scripts/(?:memprof|check_conventions|check_computed|check_transitional|check_layer_imports"
    r"|engine_test_support|wpt)|docs/memprof\.md$)"
)
CYRILLIC = re.compile(r"[\u0400-\u04FF]")
# The authors of a vendored crate test with letters of every script: what they quote
# is data, not prose.
QUOTED = re.compile(r"\"[^\"]*\"|'[^']'|`[^`]*`")
ENGLISH_ONLY = "8 English only: Cyrillic added in an engine path"


def cyrillic_added(path, text):
    """True when an added line of an engine path contains Cyrillic."""
    if path.startswith("vendor/"):
        text = QUOTED.sub("", text)
    return bool(ENGINE_TEXT.search(path)) and not path.endswith(".patch") and bool(CYRILLIC.search(text))


def text_diff(base, head):
    """Added lines of the engine scripts and docs, which convention_diff does not cover."""
    return git("diff", "-U0", f"{base}..{head}", "--", "scripts", "docs/memprof.md").decode(
        "utf-8", "replace").splitlines()


# Rule 7 for float ordering: `partial_cmp(..).unwrap_or(Equal)` is not a total
# order once a NaN appears (`sort_by` may panic, `max_by` picks arbitrarily);
# `f32::total_cmp` is. Matched over whole files because rustfmt splits the
# chain across lines; a changed file may not add occurrences.
PARTIAL_FALLBACK = re.compile(
    r"partial_cmp\s*\((?:[^()]|\([^()]*\))*\)\s*\.unwrap_or(?:_else|_default)?\s*\("
)

SHARED_ROOTS = ("extensions/claude-bridge/workspace/src/", "extensions/claude-bridge/packages/")
BRIDGE_ROOTS = tuple(f"extensions/claude-bridge/{part}/src/"
                     for part in ("server", "extension", "webview")) + SHARED_ROOTS
TS_EXCLUDED_DIRS = {"test", "tests", "__tests__", "__mocks__", "fixtures",
                    "__fixtures__", "test-fixtures", "generated", "__generated__"}
SHARED_EXCLUDED_DIRS = TS_EXCLUDED_DIRS | {"examples", "test-support", "dist", "node_modules"}


def production_ts(path, source):
    """Handwritten Bridge sources; declaration files count like other TS."""
    excluded = SHARED_EXCLUDED_DIRS if path.startswith(SHARED_ROOTS) else TS_EXCLUDED_DIRS
    return (path.startswith(BRIDGE_ROOTS) and path.endswith((".ts", ".tsx"))
            and not excluded.intersection(Path(path).parts)
            and not re.search(r"\.(?:test|spec|test-support|generated|gen)\.tsx?$", path)
            and not re.search(r"^\s*(?://|/\*|\*)\s*(?:@generated\b|Code generated\b|DO NOT EDIT\b)",
                              "\n".join(source.splitlines()[:10]), re.MULTILINE))


def bridge_size_debt(base, head):
    """Read committed changes only; renames retain inherited production debt."""
    changes = iter(git("diff", "--raw", "--no-abbrev", "--find-renames", "-z",
                       "--diff-filter=AMR", f"{base}..{head}", "--", *BRIDGE_ROOTS)
                   .decode("utf-8").rstrip("\0").split("\0"))
    with subprocess.Popen(["git", "-C", str(REPO), "cat-file", "--batch"],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as reader:
        for record in changes:
            if not record:
                continue
            _, _, before, after, status = record.split()
            old_path = next(changes)
            path = next(changes) if status.startswith("R") else old_path
            if not path.endswith((".ts", ".tsx")):
                continue
            source = read_blob(reader, after)
            if not production_ts(path, source):
                continue
            old = "" if status == "A" else read_blob(reader, before)
            old_size = len(old.splitlines()) if production_ts(old_path, old) else 0
            size = len(source.splitlines())
            if size > 250 and size > old_size:
                yield ("5 file over 250 lines (grew)", path, f"{old_size} -> {size}")
    if reader.returncode:
        raise subprocess.CalledProcessError(reader.returncode, reader.args)


def windows(src):
    lines = [re.sub(r"\s+", "", line) for line in src.splitlines()]
    lines = [line for line in lines if line and not line.startswith("//")
             and line not in ("{", "}", "};", ")", "),")]
    return {"\n".join(lines[i:i + 7]) for i in range(max(0, len(lines) - 6))}


def shared_counts(sources, changed):
    index = defaultdict(set)
    for filename, src in sources.items():
        if not filename.endswith("fields.rs"):
            for window in windows(src):
                index[window].add(filename)
    result = {}
    for filename in changed:
        shared = defaultdict(int)
        for window in windows(sources.get(filename, "")):
            for other in index[window] - {filename}:
                shared[other] += 1
        result[filename] = shared
    return result


def check(args):
    head = git("rev-parse", "--verify", f"{args.head}^{{commit}}").decode().strip()
    base = git("merge-base", args.base, head).decode().strip()
    sources, old_sources = tree_sources(head), tree_sources(base)
    bad, current = [], None
    in_test = False
    for line in convention_diff(base, head, old_sources, sources):
        if line.startswith("+++ b/"):
            current = line[6:]
            in_test = False
        elif line.startswith("+") and not line.startswith("+++") and current:
            if cyrillic_added(current, line[1:]):
                bad.append((ENGLISH_ONLY, current, line[1:].strip()[:110]))
            # Preserve the existing added-test exemption; shared state is still
            # checked even inside a new test module.
            if "#[cfg(test)]" in line:
                in_test = True
            if in_test and not line[1:].lstrip().startswith(("thread_local", "static")):
                continue
            for name, pattern, path in RULES:
                if re.search(path, current) and re.search(pattern, line[1:]):
                    bad.append((name, current, line[1:].strip()[:110]))

    current = None
    for line in text_diff(base, head):
        if line.startswith("+++ "):
            current = line[6:] if line.startswith("+++ b/") else None
        elif line.startswith("+") and current and cyrillic_added(current, line[1:]):
            bad.append((ENGLISH_ONLY, current, line[1:].strip()[:110]))

    changed = [name for name in sources if sources[name] != old_sources.get(name)]
    dups = []
    if changed:
        for filename in changed:
            if filename.endswith("fields.rs"):
                continue
            src = sources[filename]
            size, old_size = len(src.splitlines()), len(old_sources.get(filename, "").splitlines())
            if size > 250 and size > old_size:
                bad.append(("5 file over 250 lines (grew)", filename, f"{old_size} -> {size}"))
            if not src.lstrip("\ufeff").startswith("//!"):
                bad.append(("5 missing //! header", filename, ""))
            found = len(PARTIAL_FALLBACK.findall(src))
            old_found = len(PARTIAL_FALLBACK.findall(old_sources.get(filename, "")))
            if found > old_found:
                bad.append(("7 float order: partial_cmp(..).unwrap_or(..), use total_cmp",
                            filename, f"{old_found} -> {found}"))
        now, before = shared_counts(sources, changed), shared_counts(old_sources, changed)
        for filename in changed:
            for other, count in sorted(now[filename].items(), key=lambda pair: -pair[1]):
                old_count = before[filename].get(other, 0)
                if count >= args.dup_min and count > old_count:
                    dups.append((filename, other, f"{old_count}->{count}"))

    bad.extend(shell_ui_debt(head, REPO))
    bad.extend(bridge_size_debt(base, head))
    bad.extend(("test-written file committed", name, "") for name in git("diff", "--name-only", "--diff-filter=A", base, head).decode().splitlines() if name.startswith("extensions/claude-bridge/server/.claude/"))
    bad.extend(wire_debt(base, head, REPO))
    bad.extend(revision_literals(head, REPO))
    for name, filename, detail in bad:
        print(f"RULE {name}: {filename}: {detail}")
    for filename, other, count in dups[:60]:
        print(f"DUP {count} shared 7-line windows: {filename} <-> {other}")
    print(f"SUMMARY rules={len(bad)} dups={len(dups)}")
    return 1 if bad else 0


REPO = Path(__file__).resolve().parents[1]

if __name__ == "__main__":
    # Findings quote source lines (any script); a console code page such as
    # cp1252 on Windows CI must not turn the report into a UnicodeEncodeError.
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="backslashreplace")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base", nargs="?", default="origin/main", help="diff base revision")
    parser.add_argument("--head", default="HEAD", help="committed candidate revision")
    parser.add_argument("--dup-min", type=int, default=4, help="advisory duplicate threshold")
    try:
        sys.exit(check(parser.parse_args()))
    except subprocess.CalledProcessError as error:
        print(f"ERROR Git check failed (exit {error.returncode})", file=sys.stderr)
        sys.exit(2)

# KaminIDE crate-split guard adapter schema 1
