"""Keep lower HTML test helpers out of the ordinary Cargo feature graph.

Only a dev-dependency of kamin-html or of a lower crate may select the reviewed
support feature, and only of a crate below its owner (`ORDER`).
Cargo's resolved normal/feature edges complement manifest checks, including
workspace inheritance and target-specific dependencies. This never builds code.

The support feature of a lower crate also opens its `#[test_pub]` declarations
(`kamin-test-pub/enabled`, selected only there). Their count per file is
ratcheted in `scripts/layout_test_pub.json`: it must match exactly, so it can
only shrink; the compiler proves product code names none of them.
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


FEATURE = 'engine-test-support'
# The visibility switch of `#[test_pub]`; only a lower crate's FEATURE selects it.
OPEN = 'kamin-test-pub/enabled'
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
            if OPEN in enables and not (owner in LOWER and name == FEATURE):
                errors.append(f'{path}: only {FEATURE} of a lower HTML crate may select {OPEN}')
        tables = [('package', data), ('workspace', data.get('workspace', {}))]
        tables.extend((f'target.{target}', table)
                      for target, table in data.get('target', {}).items())
        for context, table in tables:
            for kind in ('dependencies', 'build-dependencies', 'dev-dependencies'):
                for alias, spec in table.get(kind, {}).items():
                    if (isinstance(spec, dict) and spec.get('package', alias) == 'kamin-test-pub'
                            and spec.get('features')):
                        errors.append(f'{path}: {context}.{kind}.{alias} may not select features '
                                      f'of kamin-test-pub (only {FEATURE} selects {OPEN})')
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
                r'\bfeature "' + re.escape(FEATURE) + r'"', package) or (
                package.startswith('kamin-test-pub ') and (
                    'enabled' in features.strip().split(',')
                    or re.search(r'\bfeature "enabled"', package))):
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


MARKS = 'scripts/layout_test_pub.json'
# `#[test_pub]`, `#[test_pub(fields(..))]` (plus one per listed field), `test_pub_mod! { .. }`.
MARK_WORDS = {'test_pub', 'test_pub_mod'}


def test_pub_marks(sources):
    """Per kamin-layout logical file, the declarations opened only for the facade tests.

    The compiler proves the marks: without `engine-test-support` they keep their own
    visibility, so the facade's plain build fails if product code names one. Counted
    outside comments and test files, also on test helpers (`cfg(any(test, feature =
    "engine-test-support"))`): a mark opens them too. The macro's definition
    (`macro_rules!`) is not a mark.
    """
    streams = scopes({item.logical: item.text for item in sources.values()})
    found = Counter()
    for item in sources.values():
        if item.package != 'kamin-layout':
            continue
        words, whole, _ = streams[item.logical]
        if whole:
            continue
        for index, word in enumerate(words):
            if (word in MARK_WORDS
                    and not (index > 1 and words[index - 1] == '!' and words[index - 2] == 'macro_rules')):
                found[item.logical] += 1
                # Each field a `fields(a, b)` list opens is one more opening.
                if word == 'test_pub' and words[index + 1:index + 2] == ['(']:
                    end = words.index(')', index)
                    if 'fields' in words[index:end]:
                        at = words.index('fields', index) + 2
                        found[item.logical] += sum(w not in (',', ')') for w in words[at:words.index(')', at)])
    return dict(sorted(found.items()))


def marks_errors(root, found=None):
    """Ratchet: the recorded mark count of each file may only shrink, and stays exact."""
    root = Path(root)
    if found is None:
        found = test_pub_marks(read_sources(root))
    recorded = json.loads((root / MARKS).read_text(encoding='utf-8'))['test_pub']
    errors = []
    for path in sorted(set(found) | set(recorded)):
        have, allowed = found.get(path, 0), recorded.get(path, 0)
        if have > allowed:
            errors.append(f'{MARKS}: {path}: {have} #[test_pub] marks, recorded {allowed} '
                          '(a new test-only opening: name it from a test of its own crate instead)')
        elif have < allowed:
            errors.append(f'{MARKS}: {path}: {have} #[test_pub] marks, recorded {allowed}: '
                          'record the reduction (--write-marks)')
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=ROOT)
    parser.add_argument('--features', action='append', default=[])
    parser.add_argument('--write-marks', action='store_true',
                        help='record a reduction of the #[test_pub] marks; growth is refused')
    args = parser.parse_args()
    if args.write_marks:
        found = test_pub_marks(read_sources(args.root))
        growth = [error for error in marks_errors(args.root, found) if 'a new test-only' in error]
        if growth:
            for error in growth:
                print(error)
            return 1
        (args.root / MARKS).write_text(json.dumps(
            {'reason': 'kamin-layout declarations open (pub) only for the facade tests that need '
                       'the full document or the bound render (#[test_pub], ARCHITECTURE.md); '
                       'the count of each file may only shrink',
             'test_pub': found}, indent=1, ensure_ascii=False) + '\n', encoding='utf-8', newline='\n')
        print(f'{MARKS}: {sum(found.values())} marks in {len(found)} files')
        return 0
    errors = check(args.root, args.features) + marks_errors(args.root)
    for error in errors:
        print(error)
    if not errors:
        print('engine-test-support: absent from ordinary dependencies and resolved features')
    return bool(errors)


if __name__ == '__main__':
    raise SystemExit(main())
