"""Identify explicit test-only Rust items without filename-based exemptions.

Only exact cfg(test), test and cfg(any(test, feature = "engine-test-support"))
attributes establish test ownership. Default-path
external modules inherit it, including descendants. Custom path modules and other
cfg branches remain production, conservatively; this inventory is not rustc.
A directory `#[path = "dir"]` on a top-level inline module of a file (the
facade's mirrors of lower crate tests, `lower_tests.rs`) only names where its
nested modules live: they are tracked at that directory's module path, so a
`#[cfg(test)] mod tests;` declared there owns the file at its own path.
"""

from rust_layer_paths import file_module, tokens


SUPPORT = ['#', '[', 'cfg', '(', 'any', '(', 'test', ',', 'feature', '=',
           '"engine-test-support"', ')', ')', ']']


def scope_words(source):
    """Retain a feature literal only in the exact reviewed cfg attribute.

    Other literals remain excluded from field/access accounting. Keeping the
    literal here prevents another feature, raw string, or extra cfg branch
    from acquiring a test exemption through a literal-blind token stream.
    """
    stream = [word for word, _ in tokens(source, keep_literals=True)]
    selected = {index + 10 for index in range(len(stream))
                if stream[index:index + len(SUPPORT)] == SUPPORT}
    selected |= {index + 4 for index in range(len(stream))
                 if stream[index:index + 4] == ['#', '[', 'path', '=']}
    return [word for index, word in enumerate(stream)
            if index in selected or not ('"' in word or (len(word) > 1 and word.endswith("'")))]


def scopes(sources):
    """Per path: (words, whole file is test-owned, test-owned ranges)."""
    return {path: (words, kind is not None, ranges)
            for path, (words, kind, ranges) in scope_kinds(sources).items()}


def scope_kinds(sources):
    """Per path: (words, owner kind of the whole file, test-owned ranges).

    The kind comes from the attribute declaring the file's module or an
    ancestor: 'test' under `cfg(test)` or `test`, 'support' only under
    `cfg(any(test, feature = "engine-test-support"))` (a helper the feature
    compiles for the facade tests), else None. Never from the file name.
    """
    streams, test_ranges, test_modules = {}, {}, []
    for path, source in sources.items():
        words = scope_words(source)
        streams[path] = words
        module = file_module(path)
        parents, ranges = [], []
        index = 0
        while index < len(words):
            exact_cfg = words[index:index + 7] == ['#', '[', 'cfg', '(', 'test', ')', ']']
            exact_test = words[index:index + 4] == ['#', '[', 'test', ']']
            exact_support = words[index:index + len(SUPPORT)] == SUPPORT
            if exact_cfg or exact_test or exact_support:
                size = 7 if exact_cfg else (4 if exact_test else len(SUPPORT))
                start, end = index, index + size
                # Include preceding attributes; a custom path must not exempt an
                # unrelated file at the default module path.
                while start and words[start - 1] == ']':
                    previous, depth = start - 2, 1
                    while previous >= 0 and depth:
                        depth += (words[previous] == ']') - (words[previous] == '[')
                        previous -= 1
                    if previous < 0 or words[previous] != '#':
                        break
                    start = previous
                while end < len(words) and words[end] not in ('{', ';'):
                    end += 1
                declaration = words[start:end]
                if 'mod' in declaration and 'path' not in declaration:
                    at = declaration.index('mod')
                    test_modules.append((module + (declaration[at + 1],), exact_support))
                if end < len(words) and words[end] == '{':
                    depth, end = 1, end + 1
                    while end < len(words) and depth:
                        depth += (words[end] == '{') - (words[end] == '}')
                        end += 1
                ranges.append((start, end))
            if words[index] == '{':
                parents.append(module)
                directory = words[index - 8:index - 2] if index >= 8 else []
                if (index >= 2 and words[index - 2] == 'mod' and len(parents) == 1
                        and directory[:4] == ['#', '[', 'path', '='] and directory[5:] == [']']):
                    folder = path.rsplit('/', 1)[0] + '/' + directory[4].strip('"')
                    module = file_module(folder + '/mod.rs')
                elif index >= 2 and words[index - 2] == 'mod':
                    module += (words[index - 1],)
            elif words[index] == '}' and parents:
                module = parents.pop()
            index += 1
        test_ranges[path] = ranges
    result = {}
    for path, words in streams.items():
        module = file_module(path)
        owners = [support for prefix, support in test_modules if module[:len(prefix)] == prefix]
        kind = None if not owners else ('support' if all(owners) else 'test')
        result[path] = words, kind, test_ranges[path]
    return result
