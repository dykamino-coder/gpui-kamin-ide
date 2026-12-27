"""Enforce ARCHITECTURE.md's HTML phase dependencies, including all cfg branches.

Run from any directory. Exceptions name the exact source file and Rust path,
an occurrence budget, an owner and a concrete removal task. Stale exceptions
fail. CI's --base additionally prevents increasing the exception inventory.
The paint order that kamin-layout owns (LAYOUT_OWNED) is of the layout phase.
Root/intermediate reexports and aliases resolve to their defining modules.
Macro expansion/generated imports and include! contents are not resolved;
literal explicit paths in macro bodies are still scanned (all cfg branches).
"""

import argparse
from collections import Counter
import json
from pathlib import Path
import subprocess
import sys

# Support embedded Python distributions that omit the script directory.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from rust_layer_paths import dependencies, file_module
from rust_layer_exports import Exports
from html_source_inventory import PREFIX, read
from html_guard_paths import normalize


REPO = Path(__file__).resolve().parent.parent
ALLOWLIST = 'scripts/layer_import_allowlist.json'
STAGE = {'dom': 0, 'box_facts': 0, 'font_facts': 0, 'style': 1, 'layout': 2, 'text': 2, 'paint': 3, 'svg': 3, 'render': 4}

# ARCHITECTURE.md, `crates/html-layout`: the paint order that layout calls lives in
# kamin-layout under its former paint paths. Cargo keeps this crate off the others.
LAYOUT_OWNED = ('paint::coordinator', 'paint::continuation', 'paint::raster',
                'paint::decorations::clone_hidden')


def phase(path):
    """The phase that owns a logical module path."""
    if any(path == owned or path.startswith(owned + '::') for owned in LAYOUT_OWNED):
        return 'layout'
    return path.split('::')[0]


def unlisted(files):
    """Files of kamin-layout in a later phase's folder that LAYOUT_OWNED omits."""
    return [item.physical for item in files.values() if item.package == 'kamin-layout'
            and STAGE.get(phase(module(item.logical.removeprefix(PREFIX))), 0) > STAGE['layout']]


def module(relative):
    return '::'.join(file_module(relative))


def forbidden(source, target):
    return STAGE[target] > STAGE[source] and (source, target) != ('dom', 'style')


def inventory(files):
    found = []
    sources = {name.removeprefix(PREFIX): normalize(item.text)
               for name, item in files.items()}
    exports = Exports(sources)
    for relative, contents in sources.items():
        source = phase(module(relative))
        if source not in STAGE or source == 'render':
            continue
        for target, line in dependencies(contents, relative, STAGE):
            diagnostics = set()
            for resolved in exports.paths(target, STAGE):
                owner = phase(resolved)
                if owner in STAGE and forbidden(source, owner):
                    # Preserve exact debt keys when spelling already names its phase.
                    diagnostic = target if phase(target) == owner else resolved
                    diagnostics.add(diagnostic)
            found.extend((relative, path, line) for path in sorted(diagnostics))
    return found


def entries(data):
    result = {}
    for item in data:
        key = (item['file'], item['path'])
        if key in result:
            raise ValueError(f'duplicate exception: {key}')
        if not item.get('owner', '').strip() or not item.get('task', '').strip():
            raise ValueError(f'exception needs owner and removal task: {key}')
        if type(item.get('count')) is not int or item['count'] < 1:
            raise ValueError(f'exception needs a positive occurrence count: {key}')
        if '*' in item['file'] or '*' in item['path']:
            raise ValueError(f'wildcard exceptions are forbidden: {key}')
        result[key] = item['count']
    return result


def growth(root, base, current):
    revision = subprocess.check_output(
        ['git', '-C', str(root), 'merge-base', base, 'HEAD'], text=True,
    ).strip()
    present = subprocess.run(
        ['git', '-C', str(root), 'cat-file', '-e', f'{revision}:{ALLOWLIST}'],
        capture_output=True,
    )
    if present.returncode:
        # Bootstrap: the first commit installing this check records existing debt.
        return []
    previous = entries(json.loads(subprocess.check_output(
        ['git', '-C', str(root), 'show', f'{revision}:{ALLOWLIST}'], text=True,
    )))
    return [f'exception inventory grew: {file} -> {path}'
            for (file, path), count in current.items()
            if count > previous.get((file, path), 0)]


def check(root, base=None):
    allowed = entries(json.loads((root / ALLOWLIST).read_text(encoding='utf-8')))
    files = read(root)
    found = inventory(files)
    counts = Counter((file, path) for file, path, _ in found)
    errors = [f'{path}: kamin-layout owns no such module in ARCHITECTURE.md (LAYOUT_OWNED)'
              for path in unlisted(files)]
    for (file, path), count in counts.items():
        budget = allowed.get((file, path), 0)
        if count > budget:
            lines = ','.join(str(line) for f, p, line in found if (f, p) == (file, path))
            errors.append(f'{file}:{lines}: forbidden {phase(module(file))} -> {path} '
                          f'({count} references, allowed {budget})')
    for key, budget in allowed.items():
        if counts[key] < budget:
            errors.append(f'stale exception: {key[0]} -> {key[1]} '
                          f'(found {counts[key]}, recorded {budget}); shrink allowlist')
    if base:
        errors.extend(growth(root, base, allowed))
    return errors, len(found), len(allowed)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=REPO)
    parser.add_argument('--base', help='Git base revision; exception inventory may only shrink')
    args = parser.parse_args()
    try:
        errors, references, exceptions = check(args.root.resolve(), args.base)
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError) as error:
        print(f'layer imports: {error}', file=sys.stderr)
        return 1
    for error in errors:
        print(error, file=sys.stderr)
    print(f'layer imports: {len(errors)} errors; {references} inherited references '
          f'in {exceptions} exact exceptions')
    return bool(errors)


if __name__ == '__main__':
    sys.exit(main())

# KaminIDE crate-split guard adapter schema 1
