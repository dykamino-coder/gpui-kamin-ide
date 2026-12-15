"""Reviewed guard updates kept in the extraction adapter as exact source edits."""

UPDATES = {
    'check_computed.py': [
        (
            'from computed_access import aggregate, guarded\nfrom html_source_inventory import texts\nfrom computed_f2_rebaseline import approved_base\n\nROOT = Path(__file__).resolve().parents[1]\n',
            'from computed_access import aggregate, guarded\nfrom html_source_inventory import texts\nfrom computed_f2_rebaseline import approved_base, approved_ceilings\n\nROOT = Path(__file__).resolve().parents[1]\n',
        ),
        (
            '\n\ndef sources(root, revision=None):\n    return texts(root, revision)\n\n\n',
            '\n\ndef source_counts(root, revision):\n    working = texts(root)\n    current = aggregate(working)\n    baseline = texts(root, revision)\n    if working == baseline:\n        return current, current\n    del working\n    return current, aggregate(baseline)\n\n\n',
        ),
        (
            "\ndef check(root, base, write=False):\n    current = aggregate(sources(root))\n    revision = git(root, 'merge-base', base, 'HEAD').decode().strip()\n    base_sources = aggregate(sources(root, revision))\n    older = previous(root, revision)\n    if older is None:\n",
            "\ndef check(root, base, write=False):\n    revision = git(root, 'merge-base', base, 'HEAD').decode().strip()\n    current, base_sources = source_counts(root, revision)\n    older = previous(root, revision)\n    if older is None:\n",
        ),
        (
            "    changes = owner_changes(current, base_sources)\n    base_sources = approved_base(base_sources, revision)\n    older = approved_base(older, revision)\n    directory = root / INVENTORY\n    paths = sorted(directory.glob('access-*.json'))\n",
            "    changes = owner_changes(current, base_sources)\n    base_sources = approved_base(base_sources, revision)\n    older = approved_base(approved_ceilings(older, revision), revision)\n    directory = root / INVENTORY\n    paths = sorted(directory.glob('access-*.json'))\n",
        ),
    ],
    'check_conventions.py': [
        (
            'Checks committed trees, using their merge base (the same range as CI).\nClippy owns environment access, debug macros and console output checks.\n"""\n\n',
            'Checks committed trees, using their merge base (the same range as CI).\nClippy owns environment access, debug macros and console output checks.\nEngine paths are English only: an added line with Cyrillic there is an error\n(the engine moves to its own public repository); existing lines are not checked.\n"""\n\n',
        ),
        (
            'from html_source_inventory import texts, PREFIX\nfrom html_guard_paths import logical_path, normalize\n\n\n',
            'from html_source_inventory import texts, PREFIX\nfrom html_guard_paths import logical_path, normalize\nfrom git_blobs import read_blob\n\n\n',
        ),
        (
            ']\n\n# Rule 7 for float ordering: `partial_cmp(..).unwrap_or(Equal)` is not a total\n# order once a NaN appears (`sort_by` may panic, `max_by` picks arbitrarily);\n',
            ']\n\n# Engine paths that move to the public engine repository, where no Russian text is\n# allowed. Vendor patch files repeat vendor lines and are checked through those.\nENGINE_TEXT = re.compile(\n    r"^(?:crates/(?:html|html-style|heap|font-facts|alloc|engine-bench)/"\n    r"|vendor/(?:gpui|gpui-windows|gpui-base|taffy|html5ever|markup5ever_rcdom|tendril|xml-rs|resvg|usvg)/"\n    r"|scripts/(?:memprof|check_conventions|check_computed|check_transitional|check_layer_imports"\n    r"|engine_test_support|wpt)|docs/memprof\\.md$)"\n)\nCYRILLIC = re.compile(r"[\\u0400-\\u04FF]")\nENGLISH_ONLY = "8 English only: Cyrillic added in an engine path"\n\n\ndef cyrillic_added(path, text):\n    """True when an added line of an engine path contains Cyrillic."""\n    return bool(ENGINE_TEXT.search(path)) and not path.endswith(".patch") and bool(CYRILLIC.search(text))\n\n\ndef text_diff(base, head):\n    """Added lines of the engine scripts and docs, which convention_diff does not cover."""\n    return git("diff", "-U0", f"{base}..{head}", "--", "scripts", "docs/memprof.md").decode(\n        "utf-8", "replace").splitlines()\n\n\n# Rule 7 for float ordering: `partial_cmp(..).unwrap_or(Equal)` is not a total\n# order once a NaN appears (`sort_by` may panic, `max_by` picks arbitrarily);\n',
        ),
        (
            '    r"partial_cmp\\s*\\((?:[^()]|\\([^()]*\\))*\\)\\s*\\.unwrap_or(?:_else|_default)?\\s*\\("\n)\n\n\n',
            '    r"partial_cmp\\s*\\((?:[^()]|\\([^()]*\\))*\\)\\s*\\.unwrap_or(?:_else|_default)?\\s*\\("\n)\n\nBRIDGE_ROOTS = tuple(f"extensions/claude-bridge/{part}/src/"\n                     for part in ("server", "extension", "webview"))\nTS_EXCLUDED_DIRS = {"test", "tests", "__tests__", "__mocks__", "fixtures",\n                    "__fixtures__", "test-fixtures", "generated", "__generated__"}\n\n\ndef production_ts(path, source):\n    """Handwritten Bridge sources; declaration files count like other TS."""\n    return (path.startswith(BRIDGE_ROOTS) and path.endswith((".ts", ".tsx"))\n            and not TS_EXCLUDED_DIRS.intersection(Path(path).parts)\n            and not re.search(r"\\.(?:test|spec|test-support|generated|gen)\\.tsx?$", path)\n            and not re.search(r"^\\s*(?://|/\\*|\\*)\\s*(?:@generated\\b|Code generated\\b|DO NOT EDIT\\b)",\n                              "\\n".join(source.splitlines()[:10]), re.MULTILINE))\n\n\ndef bridge_size_debt(base, head):\n    """Read committed changes only; renames retain inherited production debt."""\n    changes = iter(git("diff", "--raw", "--no-abbrev", "--find-renames", "-z",\n                       "--diff-filter=AMR", f"{base}..{head}", "--", *BRIDGE_ROOTS)\n                   .decode("utf-8").rstrip("\\0").split("\\0"))\n    with subprocess.Popen(["git", "-C", str(REPO), "cat-file", "--batch"],\n                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as reader:\n        for record in changes:\n            if not record:\n                continue\n            _, _, before, after, status = record.split()\n            old_path = next(changes)\n            path = next(changes) if status.startswith("R") else old_path\n            if not path.endswith((".ts", ".tsx")):\n                continue\n            source = read_blob(reader, after)\n            if not production_ts(path, source):\n                continue\n            old = "" if status == "A" else read_blob(reader, before)\n            old_size = len(old.splitlines()) if production_ts(old_path, old) else 0\n            size = len(source.splitlines())\n            if size > 250 and size > old_size:\n                yield ("5 file over 250 lines (grew)", path, f"{old_size} -> {size}")\n    if reader.returncode:\n        raise subprocess.CalledProcessError(reader.returncode, reader.args)\n\n\n\n',
        ),
        (
            '            in_test = False\n        elif line.startswith("+") and not line.startswith("+++") and current:\n            # Preserve the existing added-test exemption; shared state is still\n            # checked even inside a new test module.\n',
            '            in_test = False\n        elif line.startswith("+") and not line.startswith("+++") and current:\n            if cyrillic_added(current, line[1:]):\n                bad.append((ENGLISH_ONLY, current, line[1:].strip()[:110]))\n            # Preserve the existing added-test exemption; shared state is still\n            # checked even inside a new test module.\n',
        ),
        (
            '                if re.search(path, current) and re.search(pattern, line[1:]):\n                    bad.append((name, current, line[1:].strip()[:110]))\n\n    changed = [name for name in sources if sources[name] != old_sources.get(name)]\n',
            '                if re.search(path, current) and re.search(pattern, line[1:]):\n                    bad.append((name, current, line[1:].strip()[:110]))\n\n    current = None\n    for line in text_diff(base, head):\n        if line.startswith("+++ "):\n            current = line[6:] if line.startswith("+++ b/") else None\n        elif line.startswith("+") and current and cyrillic_added(current, line[1:]):\n            bad.append((ENGLISH_ONLY, current, line[1:].strip()[:110]))\n\n    changed = [name for name in sources if sources[name] != old_sources.get(name)]\n',
        ),
        (
            '                    dups.append((filename, other, f"{old_count}->{count}"))\n\n    for name, filename, detail in bad:\n        print(f"RULE {name}: {filename}: {detail}")\n',
            '                    dups.append((filename, other, f"{old_count}->{count}"))\n\n    bad.extend(bridge_size_debt(base, head))\n    for name, filename, detail in bad:\n        print(f"RULE {name}: {filename}: {detail}")\n',
        ),
        (
            '\nif __name__ == "__main__":\n    parser = argparse.ArgumentParser(description=__doc__)\n    parser.add_argument("base", nargs="?", default="origin/main", help="diff base revision")\n',
            '\nif __name__ == "__main__":\n    # Findings quote source lines (any script); a console code page such as\n    # cp1252 on Windows CI must not turn the report into a UnicodeEncodeError.\n    for stream in (sys.stdout, sys.stderr):\n        stream.reconfigure(encoding="utf-8", errors="backslashreplace")\n    parser = argparse.ArgumentParser(description=__doc__)\n    parser.add_argument("base", nargs="?", default="origin/main", help="diff base revision")\n',
        ),
    ],
}

def update_guards(result, replace_once):
    for name, replacements in UPDATES.items():
        for old, new in replacements:
            result[name] = replace_once(result[name], old, new)
