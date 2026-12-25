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

from computed_test_scopes import scope_kinds
from html_source_inventory import read as read_sources
from rust_layer_paths import tokens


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
SUPPORT_LITERAL = '"engine-test-support"'
ITEMS = {'fn', 'struct', 'enum', 'union', 'trait', 'type', 'const', 'static', 'mod'}
# Facade consumers outside kamin-html whose product code may name kamin-layout declarations.
CONSUMERS = ('crates/html/examples', 'crates/engine-bench/src')


def _close(words, at):
    """Index of the bracket closing the one at `at`."""
    pairs, depth = {'(': ')', '[': ']', '{': '}'}, 0
    for index in range(at, len(words)):
        if words[index] == words[at]:
            depth += 1
        elif words[index] == pairs[words[at]]:
            depth -= 1
            if not depth:
                return index
    return len(words) - 1


def _declaration(words, at):
    """Index of the declaration keyword after attributes, visibility and qualifiers."""
    while words[at:at + 2] == ['#', '[']:
        at = _close(words, at + 1) + 1
    if words[at] == 'pub':
        at += 1
        if words[at] == '(':
            at = _close(words, at) + 1
    while words[at] in ('unsafe', 'async', 'extern') or (
            words[at] == 'const' and words[at + 1] in ('fn', 'unsafe', 'async')):
        at += 1
    return at


def _impls(words):
    """(body start, body end, self type) of every `impl` block."""
    found = []
    for index, word in enumerate(words):
        if word != 'impl' or (index and words[index - 1] in ('&', '->', '(', ',', ':', '=', '<', 'dyn')):
            continue
        brace = index + 1
        while brace < len(words) and words[brace] not in ('{', ';'):
            brace += 1
        if brace >= len(words) or words[brace] != '{':
            continue
        head = words[index + 1:brace]
        if head[:1] == ['<']:
            depth = 0
            for close, token in enumerate(head):
                depth += (token == '<') - (token == '>')
                if not depth:
                    break
            head = head[close + 1:]
        if 'for' in head:
            head = head[len(head) - head[::-1].index('for'):]
        if 'where' in head:
            head = head[:head.index('where')]
        name = None
        for token in head:
            if token == '<':
                break
            if token.isidentifier():
                name = token
        found.append((brace, _close(words, brace), name))
    return found


def _openings(words):
    """Names of the declarations each mark opens, in order of the stream."""
    impls = _impls(words)
    names = []
    for index, word in enumerate(words):
        if word not in ('test_pub', 'test_pub_mod') or words[index - 2:index] != ['#', '[']:
            continue
        item, fields = True, []
        if word == 'test_pub' and words[index + 1] == '(':
            arguments = words[index + 2:_close(words, index + 1)]
            item = 'item' in arguments or 'fields' not in arguments
            if 'fields' in arguments:
                at = arguments.index('fields') + 1
                fields = [w for w in arguments[at + 1:_close(arguments, at)] if w != ',']
        at = _declaration(words, _close(words, index - 1) + 1)
        keyword = words[at]
        if keyword == 'use':
            end = words.index(';', at)
            leaves = [words[k] for k in range(at + 1, end)
                      if (words[k].isidentifier() or words[k] == '*')
                      and words[k + 1] in (',', '}', ';')]
            names += [f'use {leaf}' for leaf in leaves]
            continue
        if keyword not in ITEMS:
            names.append(f'? {keyword}')
            continue
        name = words[at + 1]
        owner = [t for start, end, t in impls if start < index < end]
        qualified = f'{owner[-1]}::{name}' if owner and keyword == 'fn' else name
        if keyword == 'mod':
            qualified = f'mod {name}'
        if item:
            names.append(qualified)
        names += [f'{name}.{field}' for field in fields]
    return names


def test_pub_marks(sources):
    """Per kamin-layout logical file, the declarations opened only for the facade tests.

    One name per opened declaration: an item (`fn`, a method as `Type::name`, a
    type, `mod name`, `use leaf`) and each field a `fields(..)` list names
    (`Struct.field`). The compiler proves them: without `engine-test-support` they
    keep their own visibility, so the facade's plain build fails if product code
    names one. Counted outside `cfg(test)` files, also in a file the support cfg
    declares (whatever its name): the feature compiles it for the facade tests.
    """
    streams = scope_kinds({item.logical: item.text for item in sources.values()})
    found = {}
    for item in sources.values():
        if item.package != 'kamin-layout':
            continue
        words, kind, _ = streams[item.logical]
        names = [] if kind == 'test' else _openings(words)
        if names:
            found[item.logical] = sorted(names)
    return dict(sorted(found.items()))


def test_only_pub(sources, extra_product=()):
    """`kamin-layout` plain `pub` declarations whose name no product code spells.

    Product code is kamin-html outside its test scopes plus `extra_product` (its
    examples and engine-bench). A name, not a resolved path: an item whose name
    product code spells elsewhere is not counted. Returns sorted `path::name` entries.
    """
    streams = scope_kinds({item.logical: item.text for item in sources.values()})

    def outside(logical, support=False):
        words, kind, ranges = streams[logical]
        if kind == 'test' or (kind == 'support' and not support):
            return []
        if support:
            # Test helpers under `cfg(any(test, feature = ..))` reach the facade tests too.
            ranges = [(start, end) for start, end in ranges if SUPPORT_LITERAL not in
                      words[start:next((k for k in range(start, end) if words[k] in ('{', ';')), end)]]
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
        for index, word in outside(item.logical, support=True):
            if word != 'pub' or index + 3 >= len(words) or words[index + 1] == '(':
                continue
            at = _declaration(words, index)
            if words[at] in ITEMS:
                name = words[at + 1]
            elif words[at + 1] == ':' and words[at + 2] != ':':
                name = words[at]
            else:
                continue
            if name.isidentifier() and name not in product:
                found.append(f'{item.logical}::{name}')
    return sorted(found)


def bypass_errors(sources, manifests=()):
    """The known ways to open a kamin-layout declaration past a counted mark are errors.

    `test_pub` only as `#[test_pub` and `test_pub_mod` only as its macro call (or
    its definition in the crate root); `kamin_test_pub` only in the one
    `extern crate kamin_test_pub;` of the root; no glob under a mark; no mark in a
    `macro_rules!` body or on a name that is not an identifier; no renamed
    dependency on the macro crate. Not every way: an impl of an external trait
    (`AsRef`, `Deref`) under the feature, another proc-macro crate or `include!`
    are not caught (ARCHITECTURE.md lists the limits).
    """
    errors = []
    for item in sources.values():
        if item.package != 'kamin-layout':
            continue
        root = item.physical.endswith('crates/html-layout/src/lib.rs')
        words = [word for word, _ in tokens(item.text)]
        for index, word in enumerate(words):
            marked = words[index - 2:index] == ['#', '[']
            if word == 'test_pub' and not marked:
                errors.append(f'{item.physical}: `test_pub` outside `#[test_pub]` opens a declaration '
                              'past the ratchet (path, cfg_attr, alias or import)')
            elif word == 'test_pub_mod' and not marked and not (
                    root and words[index - 2:index] == ['macro_rules', '!']):
                errors.append(f'{item.physical}: `test_pub_mod` outside its macro call')
            elif word == 'kamin_test_pub' and not (
                    root and words[index - 2:index] == ['extern', 'crate'] and words[index + 1:index + 2] == [';']):
                errors.append(f'{item.physical}: `kamin_test_pub` outside the one '
                              '`extern crate kamin_test_pub;` of the crate root')
        errors += [f'{item.physical}: glob under #[test_pub] opens names past the ratchet'
                   for name in _openings(words) if name == 'use *']
        # One mark in a `macro_rules!` body opens a declaration per call, under one
        # `$` name: neither its count nor its names are known.
        bodies = [(index + 3, _close(words, index + 3)) for index in range(len(words) - 3)
                  if words[index:index + 2] == ['macro_rules', '!'] and words[index + 3] in '({[']
        errors += [f'{item.physical}: #[{words[index]}] inside a macro_rules! body opens '
                   'declarations past the ratchet'
                   for index, word in enumerate(words)
                   if word in ('test_pub', 'test_pub_mod') and words[index - 2:index] == ['#', '[']
                   and any(start < index < end for start, end in bodies)]
        errors += [f'{item.physical}: #[test_pub] opens `{name}`, which is not a declared name'
                   for name in _openings(words) if name != 'use *' and not all(
                       part.isidentifier() for part in re.split(r'::|\.| ', name.removeprefix('mod ')
                                                                .removeprefix('use ')))]
    for path, text in manifests:
        if re.search(r'package\s*=\s*"kamin-test-pub"', text):
            errors.append(f'{path}: renamed dependency on kamin-test-pub')
    return errors


def consumers(root):
    return [path.read_text(encoding='utf-8') for folder in CONSUMERS
            for path in sorted((Path(root) / folder).rglob('*.rs'))]


def marks_errors(root, found=None, plain=None):
    """The opened names of each file may only shrink and stay exact; a plain `pub`
    no product names is an error unless a pub interface needs it (`required_pub`)."""
    root = Path(root)
    recorded = json.loads((root / MARKS).read_text(encoding='utf-8'))
    if found is None:
        sources = read_sources(root)
        found = test_pub_marks(sources)
        plain = test_only_pub(sources, consumers(root))
    errors = []
    for path in sorted(set(found) | set(recorded['test_pub'])):
        have, allowed = Counter(found.get(path, [])), Counter(recorded['test_pub'].get(path, []))
        errors += [f'{MARKS}: {path}: new test-only opening {name} '
                   '(name it from a test of its own crate instead)'
                   for name in sorted((have - allowed).elements())]
        errors += [f'{MARKS}: {path}: {name} is no longer opened: record the reduction (--write-marks)'
                   for name in sorted((allowed - have).elements())]
    if plain is not None:
        categories = recorded.get('required_pub', {})
        errors += [f'{MARKS}: required_pub entry {entry} has no category '
                   '(private_interfaces, struct_update or feature:<name>)'
                   for entry, category in sorted(categories.items())
                   if not re.fullmatch(r'private_interfaces|struct_update|feature:[\w-]+', str(category))]
        required = Counter(list(categories))
        errors += [f'{MARKS}: plain pub in kamin-layout that no product code names: {entry} '
                   '(give it its own visibility, with #[test_pub] if the facade tests need it)'
                   for entry in sorted((Counter(plain) - required).elements())]
        errors += [f'{MARKS}: required_pub entry is no longer a plain pub: {entry}'
                   for entry in sorted((required - Counter(plain)).elements())]
    return errors


def base_errors(root, base):
    """Neither list may grow against the merge base (`git show <base>:` the JSON).

    A base that names no commit (a typo, a shallow clone) is an error; only a
    commit without the file (it predates the ratchet) has nothing to compare."""
    commit = subprocess.run(['git', 'rev-parse', '--verify', '--quiet', f'{base}^{{commit}}'],
                            cwd=root, text=True, capture_output=True)
    if commit.returncode:
        return [f'--base {base}: no such commit (fetch it, or deepen a shallow clone)']
    result = subprocess.run(['git', 'cat-file', '-e', f'{commit.stdout.strip()}:{MARKS}'],
                            cwd=root, capture_output=True)
    if result.returncode:
        return []  # The base predates the ratchet.
    result = subprocess.run(['git', 'show', f'{commit.stdout.strip()}:{MARKS}'], cwd=root,
                            text=True, encoding='utf-8', capture_output=True, check=True)
    then = json.loads(result.stdout)
    now = json.loads((Path(root) / MARKS).read_text(encoding='utf-8'))
    errors = []
    for path, names in sorted(now['test_pub'].items()):
        before = then.get('test_pub', {}).get(path, [])
        before = Counter(before if isinstance(before, list) else [])
        errors += [f'{MARKS}: {path}: {name} is opened, not opened at {base}'
                   for name in sorted((Counter(names) - before).elements())]
    errors += [f'{MARKS}: required_pub {entry} is not required at {base}'
               for entry in sorted(set(now.get('required_pub', {})) - set(then.get('required_pub', {})))]
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=ROOT)
    parser.add_argument('--features', action='append', default=[])
    parser.add_argument('--base', help='merge base: the recorded lists may not grow against it')
    parser.add_argument('--write-marks', action='store_true',
                        help='record a reduction of the #[test_pub] openings; growth is refused')
    args = parser.parse_args()
    if args.write_marks:
        found = test_pub_marks(read_sources(args.root))
        growth = [error for error in marks_errors(args.root, found) if 'new test-only' in error]
        if growth:
            for error in growth:
                print(error)
            return 1
        recorded = json.loads((args.root / MARKS).read_text(encoding='utf-8'))
        recorded['test_pub'] = found
        (args.root / MARKS).write_text(json.dumps(recorded, indent=1, ensure_ascii=False) + '\n',
                                       encoding='utf-8', newline='\n')
        print(f'{MARKS}: {sum(map(len, found.values()))} openings in {len(found)} files')
        return 0
    errors = check(args.root, args.features) + marks_errors(args.root)
    errors += bypass_errors(read_sources(args.root),
                            [(str(path), path.read_text(encoding='utf-8'))
                             for path in sorted(args.root.glob('**/Cargo.toml')) if 'target' not in path.parts])
    if args.base:
        errors += base_errors(args.root, args.base)
    for error in errors:
        print(error)
    if not errors:
        print('engine-test-support: absent from ordinary dependencies and resolved features')
    return bool(errors)


if __name__ == '__main__':
    raise SystemExit(main())
