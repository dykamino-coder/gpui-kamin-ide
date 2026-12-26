"""Regressions for the narrow dev-only lower HTML helper contract."""

from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

from check_engine_test_support import (base_errors, bypass_errors, check, graph_errors,
                                       manifest_errors, marks_errors,
                                       test_only_pub, test_pub_marks)
from html_source_inventory import inventory
from rust_layer_paths import tokens


def document(owner, **entries):
    return {'package': {'name': owner}, **entries}


class ManifestContract(unittest.TestCase):
    def test_font_contract_helpers_obey_the_same_dev_only_boundary(self):
        dependency = {'kamin-font-facts': {'features': ['engine-test-support']}}
        self.assertEqual(manifest_errors({
            'lower': document('kamin-font-facts', features={'engine-test-support': []}),
            'upper': document('kamin-html', **{'dev-dependencies': dependency})}), [])
        for owner in ('kamin-html', 'kamin-style', 'kamin-layout', 'kamin-paint'):
            with self.subTest(owner=owner):
                self.assertTrue(manifest_errors({
                    'consumer': document(owner, dependencies=dependency)}))

    def test_only_upper_dev_dependency_can_activate_support(self):
        allowed = {'features': {'engine-test-support': ['gpui/test-support']}}
        documents = {
            'lower': document('kamin-layout', **allowed),
            'upper': document('kamin-html', **{'dev-dependencies': {
                'layout': {'package': 'kamin-layout', 'features': ['engine-test-support']}}})}
        self.assertEqual(manifest_errors(documents), [])
        # A lower crate's tests may use the support of a crate below it.
        below = {'paint': document('kamin-paint', **{'dev-dependencies': {
            'kamin-layout': {'features': ['engine-test-support']}}})}
        self.assertEqual(manifest_errors(below), [])
        for owner, kind in [('kamin-html', 'dependencies'),
                            ('kamin-html', 'build-dependencies'),
                            ('kamin-style', 'dev-dependencies'),
                            ('kamin-layout', 'dev-dependencies'),
                            ('engine-bench', 'dev-dependencies')]:
            with self.subTest(owner=owner, kind=kind):
                invalid = {'upper': document(owner, **{kind: {
                    'kamin-layout': {'optional': True, 'features': ['engine-test-support']}}})}
                self.assertTrue(manifest_errors(invalid))

    def test_only_lower_support_feature_opens_test_pub(self):
        self.assertEqual(manifest_errors({'lower': document('kamin-layout', features={
            'engine-test-support': ['kamin-test-pub/enabled']})}), [])
        for owner, name in [('kamin-layout', 'default'), ('kamin-html', 'engine-test-support'),
                            ('engine-bench', 'engine-bench')]:
            with self.subTest(owner=owner, name=name):
                self.assertTrue(manifest_errors({'crate': document(owner, features={
                    name: ['kamin-test-pub/enabled']})}))
        self.assertTrue(manifest_errors({'crate': document('kamin-layout', dependencies={
            'kamin-test-pub': {'path': '../test-pub', 'features': ['enabled']}})}))
        self.assertTrue(graph_errors('kamin-test-pub v1.0.0 (C:\\x)|enabled\n'))
        self.assertEqual(graph_errors('kamin-test-pub v1.0.0 (C:\\x)|\n'), [])

    def test_default_aliases_and_feature_forwarding_are_rejected(self):
        for expression in ('engine-test-support', 'kamin-layout/engine-test-support',
                           'kamin-layout?/engine-test-support'):
            self.assertTrue(manifest_errors({'lower': document('kamin-layout',
                features={'default': [expression]})}))
        self.assertTrue(manifest_errors({'upper': document('kamin-html',
            features={'engine-test-support': []})}))

    def test_target_and_workspace_dependency_tables_are_checked(self):
        dependency = {'kamin-layout': {'features': ['engine-test-support']}}
        for data in ({'target': {'cfg(windows)': {'dependencies': dependency}}},
                     {'workspace': {'dependencies': dependency}}):
            self.assertTrue(manifest_errors({'Cargo.toml': document('kamin-html', **data)}))

    def test_resolved_root_features_and_feature_edges_are_checked(self):
        self.assertTrue(graph_errors('kamin-layout v1.0|default,engine-test-support'))
        self.assertTrue(graph_errors('kamin-layout feature "engine-test-support"'))
        self.assertFalse(graph_errors('engine-test-support-tool v1.0|default\n'
                                      'kamin-layout v1.0|not-engine-test-support'))


@unittest.skipUnless(shutil.which('cargo'), 'Cargo is required for resolved graph regression')
class ResolvedContract(unittest.TestCase):
    def test_dev_feature_does_not_leak_but_normal_activation_fails(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            # Graph resolution queries rustc; isolate this fixture from any
            # machine-wide compiler cache without building or changing a profile.
            (root / '.cargo').mkdir()
            (root / '.cargo/config.toml').write_text(
                '[build]\nrustc-wrapper = ""\n', encoding='utf-8')
            (root / 'Cargo.toml').write_text(
                '[workspace]\nresolver = "2"\nmembers = ["upper", "lower"]\n', encoding='utf-8')
            for name in ('upper', 'lower'):
                (root / name / 'src').mkdir(parents=True)
                (root / name / 'src/lib.rs').write_text('', encoding='utf-8')
            (root / 'lower/Cargo.toml').write_text('''[package]
name = "kamin-layout"
version = "0.0.0"
edition = "2021"
[features]
engine-test-support = []
''', encoding='utf-8')
            manifest = root / 'upper/Cargo.toml'
            source = '''[package]
name = "kamin-html"
version = "0.0.0"
edition = "2021"
[dependencies]
kamin-layout = { path = "../lower" }
[dev-dependencies]
kamin-layout = { path = "../lower", features = ["engine-test-support"] }
'''
            manifest.write_text(source, encoding='utf-8')
            subprocess.run(['cargo', 'generate-lockfile', '--offline'], cwd=root,
                           check=True, capture_output=True)
            self.assertEqual(check(root), [])
            dev = subprocess.check_output(['cargo', 'tree', '--workspace', '--edges',
                'normal,dev,features', '--prefix', 'none', '--format', '{p}|{f}',
                '--offline', '--locked'], cwd=root, text=True)
            self.assertTrue(graph_errors(dev), 'fixture must actually enable dev helpers')
            manifest.write_text(source.replace('path = "../lower" }',
                'path = "../lower", features = ["engine-test-support"] }'), encoding='utf-8')
            self.assertTrue(any('normal Cargo graph' in error for error in check(root)))

class TestPubMarks(unittest.TestCase):
    LOWER = 'crates/html-layout/src/layout/x.rs'
    X = 'crates/html/src/layout/x.rs'

    def sources(self, lower, upper=''):
        return inventory({self.LOWER: lower, 'crates/html/src/render.rs': upper,
                          'crates/html-layout/src/lib.rs':
                              'macro_rules! test_pub_mod { () => {} }\n'})

    def test_names_every_opened_item_and_field(self):
        lower = ('#[test_pub]\npub(crate) fn only_tests() {}\n'
                 '#[test_pub(fields(field, new))]\npub struct S { pub(crate) field: u8, new: u8 }\n'
                 '#[derive(Clone)]\n#[test_pub(item, fields(a))]\npub(crate) struct T { pub(crate) a: u8 }\n'
                 'impl<K: Clone> Tr for Vec<K> {}\n'
                 "impl<'a> S {\n    #[test_pub]\n    pub(crate) fn new() -> Self { todo!() }\n}\n"
                 '#[test_pub]\npub(crate) use inner::{Leaf, Other as Renamed};\n'
                 'test_pub_mod! { pub(crate) mod inner; }\n'
                 '// #[test_pub] in a comment\nconst NAME: &str = "#[test_pub]";\n'
                 '#[cfg(any(test, feature = "engine-test-support"))]\n#[test_pub]\nfn helper() {}\n')
        # The facade spelling a name does not matter: the compiler proves the marks.
        upper = 'fn f() { only_tests(); new(); }\n'
        found = test_pub_marks(self.sources(lower, upper))
        self.assertEqual(found, {self.X: sorted([
            'only_tests', 'S.field', 'S.new', 'T', 'T.a', 'S::new', 'use Leaf', 'use Renamed',
            'mod inner', 'helper'])})

    def test_marked_module_stays_a_module_level_declaration(self):
        words = [word for word, _ in tokens('test_pub_mod! { #[cfg(test)] mod inner; }\nmod next;')]
        self.assertEqual(words, ['#', '[', 'test_pub_mod', ']', '#', '[', 'cfg', '(', 'test', ')',
                                 ']', 'mod', 'inner', ';', 'mod', 'next', ';'])

    def test_plain_pub_without_a_product_name_is_found(self):
        lower = ('pub fn bypass() {}\npub fn shown() {}\npub(crate) fn narrow() {}\n'
                 'pub struct P { pub hidden: u8, pub seen: u8 }\n')
        upper = 'fn f() { shown(); let p: P = todo!(); p.seen; }\n#[cfg(test)]\nmod tests { fn t() { bypass(); } }\n'
        self.assertEqual(test_only_pub(self.sources(lower, upper)),
                         [f'{self.X}::bypass', f'{self.X}::hidden'])

    def test_ratchet_is_by_name_and_plain_pub_has_no_allowance(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'scripts').mkdir()
            (root / 'scripts/layout_test_pub.json').write_text(
                '{"required_pub": {"x::Iface": "private_interfaces"}, "test_pub": {"x": ["a", "b"], "y": ["c"]}}',
                encoding='utf-8')
            # Swapping one opening for another in the same file is growth, not a wash.
            errors = marks_errors(root, {'x': ['a', 'z'], 'y': ['c']}, ['x::Iface'])
            self.assertEqual(len(errors), 2)
            self.assertIn('new test-only opening z', errors[0])
            self.assertIn('b is no longer opened', errors[1])
            errors = marks_errors(root, {'x': ['a', 'b'], 'y': ['c']}, ['x::Iface', 'x::bypass'])
            self.assertEqual(len(errors), 1)
            self.assertIn('no product code names: x::bypass', errors[0])
            self.assertIn('no longer a plain pub: x::Iface',
                          marks_errors(root, {'x': ['a', 'b'], 'y': ['c']}, [])[0])
            self.assertEqual(marks_errors(root, {'x': ['b', 'a'], 'y': ['c']}, ['x::Iface']), [])


class BypassRules(unittest.TestCase):
    ROOT = 'crates/html-layout/src/lib.rs'
    LOWER = 'crates/html-layout/src/layout/x.rs'

    def errors(self, lower, root='#[macro_use]\nextern crate kamin_test_pub;\n', manifests=()):
        return bypass_errors(inventory({self.ROOT: root + 'macro_rules! test_pub_mod { () => {} }\n',
                                        self.LOWER: lower}), manifests)

    def test_counted_marks_pass(self):
        self.assertEqual(self.errors('#[test_pub]\npub(crate) fn a() {}\n'
                                     '#[test_pub(item, fields(x))]\npub(crate) struct S { pub(crate) x: u8 }\n'
                                     'test_pub_mod! { mod inner; }\n#[test_pub]\npub(crate) use inner::Leaf;\n'), [])

    def test_each_other_spelling_of_the_mark_is_an_error(self):
        for lower in ('#[kamin_test_pub::test_pub]\npub(crate) fn a() {}\n',
                      '#[::kamin_test_pub::test_pub]\npub(crate) fn a() {}\n',
                      '#[cfg_attr(feature = "engine-test-support", test_pub)]\npub(crate) fn a() {}\n',
                      'use kamin_test_pub::test_pub as open;\n#[open]\npub(crate) fn a() {}\n',
                      'crate::test_pub_mod! { mod inner; }\n'):
            with self.subTest(lower=lower):
                self.assertTrue(self.errors(lower))

    def test_crate_name_only_in_the_root_extern_crate(self):
        self.assertTrue(self.errors('', root='#[macro_use]\nextern crate kamin_test_pub as other;\n'))
        self.assertTrue(self.errors('extern crate kamin_test_pub;\n'))

    def test_glob_under_a_mark_is_an_error(self):
        self.assertTrue(self.errors('#[test_pub]\npub(crate) use inner::*;\n'))

    def test_mark_in_a_macro_rules_body_is_an_error(self):
        for lower in ('macro_rules! open { ($name:ident) => { #[test_pub]\npub(crate) fn $name() {} }; }\n',
                      'macro_rules! open { ($v:vis) => { #[test_pub]\n$v fn a() {} }; }\n',
                      'macro_rules! open { () => { test_pub_mod! { mod inner; } }; }\n'):
            with self.subTest(lower=lower):
                self.assertTrue(any('macro_rules' in error for error in self.errors(lower)))

    def test_renamed_macro_dependency_is_an_error(self):
        manifest = ('crates/html-layout/Cargo.toml',
                    '[dependencies]\nopen = { package = "kamin-test-pub", path = "../test-pub" }\n')
        self.assertTrue(self.errors('', manifests=[manifest]))


class RecordedLists(unittest.TestCase):
    def test_helper_file_counts_by_its_declaring_attribute_not_its_name(self):
        support = '#[cfg(any(test, feature = "engine-test-support"))]\n'
        sources = inventory({
            'crates/html-layout/src/lib.rs': 'macro_rules! test_pub_mod { () => {} }\nmod layout;\n',
            'crates/html-layout/src/layout/mod.rs': f'{support}mod probe;\n{support}mod probe_tests;\n'
                                             f'{support}mod tests;\n{support}mod latest;\n'
                                             '#[cfg(test)]\nmod helper;\n'
                                             f'{support}pub fn helper() {{}}\n',
            'crates/html-layout/src/layout/probe.rs': 'pub fn reach() {}\n',
            'crates/html-layout/src/layout/probe_tests.rs': 'pub fn named_test() {}\n',
            'crates/html-layout/src/layout/tests/mod.rs': '#[test_pub]\npub(crate) fn in_tests_dir() {}\n',
            'crates/html-layout/src/layout/latest.rs': '#[test_pub]\npub(crate) fn latest() {}\n',
            'crates/html-layout/src/layout/helper.rs': 'pub fn only_tests() {}\n'
                                                '#[test_pub]\npub(crate) fn unseen() {}\n',
            'crates/html/src/render.rs': ''})
        found = test_only_pub(sources)
        self.assertIn('crates/html/src/layout/probe.rs::reach', found)
        self.assertIn('crates/html/src/layout/probe_tests.rs::named_test', found)
        self.assertTrue(any(entry.endswith('::helper') for entry in found))
        # Under `cfg(test)` alone the file is not compiled for the facade tests.
        self.assertFalse(any('only_tests' in entry for entry in found))
        marks = test_pub_marks(sources)
        self.assertEqual(marks.get('crates/html/src/layout/tests/mod.rs'), ['in_tests_dir'])
        self.assertEqual(marks.get('crates/html/src/layout/latest.rs'), ['latest'])
        self.assertNotIn('crates/html/src/layout/helper.rs', marks)

    def test_required_entry_needs_a_category(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'scripts').mkdir()
            (root / 'scripts/layout_test_pub.json').write_text(
                '{"required_pub": {"x::A": "private_interfaces", "x::B": "feature:work-counters", '
                '"x::C": ""}, "test_pub": {}}', encoding='utf-8')
            errors = marks_errors(root, {}, ['x::A', 'x::B', 'x::C'])
            self.assertEqual(len(errors), 1)
            self.assertIn('x::C has no category', errors[0])

    def test_lists_may_not_grow_against_the_base(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = lambda *args: subprocess.run(['git', *args], cwd=root, check=True, capture_output=True)
            run('init', '-q')
            (root / 'scripts').mkdir()
            marks = root / 'scripts/layout_test_pub.json'
            marks.write_text('{"required_pub": {"x::A": "struct_update"}, "test_pub": {"x": ["a", "b"]}}',
                             encoding='utf-8')
            run('add', '.')
            run('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base')
            self.assertEqual(base_errors(root, 'HEAD'), [])
            marks.write_text('{"required_pub": {"x::A": "struct_update", "x::B": "struct_update"}, '
                             '"test_pub": {"x": ["a", "c"]}}', encoding='utf-8')
            errors = base_errors(root, 'HEAD')
            self.assertEqual(len(errors), 2)
            self.assertIn('c is opened, not opened at HEAD', errors[0])
            self.assertIn('required_pub x::B', errors[1])
            # A base that is no commit fails; a commit without the file has no list yet.
            self.assertIn('no such commit', base_errors(root, 'no-such-ref')[0])
            marks.unlink()
            (root / 'other').write_text('', encoding='utf-8')
            run('add', '-A')
            run('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'without')
            marks.write_text('{"required_pub": {}, "test_pub": {"x": ["a"]}}', encoding='utf-8')
            self.assertEqual(base_errors(root, 'HEAD'), [])


if __name__ == '__main__':
    unittest.main()
