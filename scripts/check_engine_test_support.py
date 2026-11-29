"""Keep lower HTML test helpers out of the ordinary Cargo feature graph.

Only a dev-dependency of kamin-html or of a lower crate may select the reviewed
support feature, and only of a crate below its owner (`ORDER`).
Cargo's resolved normal/feature edges complement manifest checks, including
workspace inheritance and target-specific dependencies. This never builds code.

It also ratchets the `pub` declarations of kamin-layout that no kamin-html
product code spells (the ones its mirrored tests need): the recorded list in
`scripts/layout_test_visibility.json` must match exactly, so it can only shrink.
"""

import argparse
from collections import Counter
import json
from pathlib import Path
import re
import subprocess
import tomllib

from computed_test_scopes import scopes
from html_source_inventory import read as read_sources
from rust_layer_paths import tokens


FEATURE = 'engine-test-support'
LOWER = {'kamin-font-facts', 'kamin-style', 'kamin-layout', 'kamin-paint'}
# Phase order: a crate's tests may use the support of the crates below it.
ORDER = ['kamin-font-facts', 'kamin-style', 'kamin-layout', 'kamin-paint', 'kamin-html']
ROOT = Path(__file__).resolve().parents[1]


def selects_support(value):
    return value.split('/')[-1] == FEATURE


def manifest_errors(documents):
    """Validate also dormant optional dependencies: they must not enable helpers."""
    errors = []
    for path, data in sorted(documents.items()):
        owner = data.get('package', {}).get('name')
        features = data.get('features', {})
        if FEATURE in features and owner not in LOWER:
            errors.append(f'{path}: support feature belongs only to lower HTML crates')
        for name, enables in features.items():
            if any(selects_support(value) for value in enables):
                errors.append(f'{path}: feature {name} must not activate {FEATURE}')
        tables = [('package', data), ('workspace', data.get('workspace', {}))]
        tables.extend((f'target.{target}', table)
                      for target, table in data.get('target', {}).items())
        for context, table in tables:
            for kind in ('dependencies', 'build-dependencies', 'dev-dependencies'):
                for alias, spec in table.get(kind, {}).items():
                    if not isinstance(spec, dict) or FEATURE not in spec.get('features', []):
                        continue
                    target = spec.get('package', alias)
                    if not (context != 'workspace' and kind == 'dev-dependencies'
                            and target in LOWER and owner in ORDER
                            and ORDER.index(target) < ORDER.index(owner)):
                        errors.append(f'{path}: {context}.{kind}.{alias} may not activate {FEATURE}')
    return errors


def read_manifests(root):
    """Read the workspace and all declared members, including target tables."""
    root = Path(root)
    workspace = tomllib.loads((root / 'Cargo.toml').read_text(encoding='utf-8'))
    paths = {root / 'Cargo.toml'}
    excluded = {path.resolve() for pattern in workspace.get('workspace', {}).get('exclude', [])
                for path in root.glob(pattern)}
    for pattern in workspace.get('workspace', {}).get('members', []):
        for directory in root.glob(pattern):
            if directory.resolve() not in excluded and (directory / 'Cargo.toml').is_file():
                paths.add(directory / 'Cargo.toml')
    return {path.relative_to(root).as_posix(): tomllib.loads(path.read_text(encoding='utf-8'))
            for path in sorted(paths)}


def graph_errors(output):
    errors = []
    for line in output.splitlines():
        # The package format catches active features on workspace roots too;
        # explicit feature edges identify the path that selected a dependency.
        package, separator, features = line.partition('|')
        if (separator and FEATURE in features.strip().split(',')) or re.search(
                r'\bfeature "' + re.escape(FEATURE) + r'"', package):
            errors.append('normal Cargo graph activates test support: ' + line.strip())
    return sorted(set(errors))


def check(root, features=()):
    errors = manifest_errors(read_manifests(root))
    command = ['cargo', 'tree', '--manifest-path', str(Path(root) / 'Cargo.toml'),
               '--workspace', '--target', 'all', '--edges', 'normal,features',
               '--prefix', 'none', '--format', '{p}|{f}', '--locked']
    if features:
        command.extend(['--features', ','.join(features)])
    result = subprocess.run(command, cwd=root, text=True, capture_output=True)
    if result.returncode:
        errors.append('Cargo feature graph failed: ' + result.stderr.strip())
    else:
        errors.extend(graph_errors(result.stdout))
    return errors


VISIBILITY = 'scripts/layout_test_visibility.json'
ITEMS = {'fn', 'struct', 'enum', 'union', 'trait', 'type', 'const', 'static', 'mod'}


def test_only_pub(sources, extra_product=()):
    """`kamin-layout` `pub` declarations whose name no product code of kamin-html spells.

    The facade's mirrored lower tests need these open (Rust cannot re-export a
    `pub(crate)` item, nor a field or a method). Product code is kamin-html outside
    its test scopes, plus `extra_product` sources (the examples). A name, not a
    resolved path: an item whose name product code spells elsewhere is not counted.
    Returns sorted `logical path::name` entries, one per declaration.
    """
    streams = scopes({item.logical: item.text for item in sources.values()})

    def outside(logical):
        words, whole, ranges = streams[logical]
        if whole:
            return []
        return [(index, word) for index, word in enumerate(words)
                if not any(start <= index < end for start, end in ranges)]

    product = {word for item in sources.values() if item.package == 'kamin-html'
               for _, word in outside(item.logical)}
    for text in extra_product:
        product.update(word for word, _ in tokens(text))
    found = []
    for item in sources.values():
        if item.package != 'kamin-layout':
            continue
        words = streams[item.logical][0]
        for index, word in outside(item.logical):
            if word != 'pub' or index + 3 >= len(words) or words[index + 1] == '(':
                continue
            at = index + 1
            while words[at] in ('unsafe', 'async') or (
                    words[at] == 'const' and words[at + 1] in ('fn', 'unsafe', 'async')):
                at += 1
            if words[at] in ITEMS:
                name = words[at + 1]
            elif words[at + 1] == ':' and words[at + 2] != ':':
                name = words[at]
            else:
                continue
            if name not in product:
                found.append(f'{item.logical}::{name}')
    return sorted(found)


def visibility_errors(root):
    """Ratchet: the recorded test-only `pub` list may only shrink, and stays exact."""
    root = Path(root)
    examples = [path.read_text(encoding='utf-8')
                for path in sorted((root / 'crates/html/examples').rglob('*.rs'))]
    found = Counter(test_only_pub(read_sources(root), examples))
    recorded = Counter(json.loads((root / VISIBILITY).read_text(encoding='utf-8'))['test_only_pub'])
    errors = [f'{VISIBILITY}: new test-only pub in kamin-layout: {entry} '
              '(keep it pub(crate), or name it from product code)'
              for entry in sorted((found - recorded).elements())]
    errors += [f'{VISIBILITY}: stale entry, remove it: {entry}'
               for entry in sorted((recorded - found).elements())]
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=ROOT)
    parser.add_argument('--features', action='append', default=[])
    parser.add_argument('--write-visibility', action='store_true',
                        help='rewrite the test-only pub list (only to record a reduction)')
    args = parser.parse_args()
    if args.write_visibility:
        examples = [path.read_text(encoding='utf-8')
                    for path in sorted((args.root / 'crates/html/examples').rglob('*.rs'))]
        entries = test_only_pub(read_sources(args.root), examples)
        (args.root / VISIBILITY).write_text(json.dumps(
            {'reason': 'kamin-layout pub declarations only the mirrored kamin-html tests need; '
                       'they return to pub(crate) when the unit tests move back into kamin-layout '
                       'with a test ChildBuild (ARCHITECTURE.md)',
             'test_only_pub': entries}, indent=1, ensure_ascii=False) + '\n', encoding='utf-8', newline='\n')
        print(f'{VISIBILITY}: {len(entries)} entries')
        return 0
    errors = check(args.root, args.features) + visibility_errors(args.root)
    for error in errors:
        print(error)
    if not errors:
        print('engine-test-support: absent from ordinary dependencies and resolved features')
    return bool(errors)


if __name__ == '__main__':
    raise SystemExit(main())
