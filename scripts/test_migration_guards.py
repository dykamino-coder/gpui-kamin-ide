import ast
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

OUT=Path(__file__).resolve().parent
ROOT=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(ROOT/'scripts'),str(OUT)]
from migration_guards import GUARDS, HELPERS, MARKER, transform, plan
from migration_write import apply

# The live guards are adapted by the first crate extraction (kamin-font-facts).
# The adapter contract is still exercised on the exact unadapted guard sources
# of the last revision before that extraction.
UNADAPTED='3727c9217d0b4f92c914ec6160df55cb1c156b6b'
ADAPTED='6a97f1d514a2adc41edf7aa7b73b02c8205f951d'


def guard_at(revision, name):
    try:
        return subprocess.check_output(['git','-C',str(ROOT),'show',f'{revision}:scripts/{name}'],
                                       stderr=subprocess.DEVNULL).decode('utf-8')
    except (OSError,subprocess.CalledProcessError):
        raise unittest.SkipTest(f'guard revision {revision} is not available')


def unadapted(name):
    live=(ROOT/'scripts'/name).read_bytes().decode('utf-8')
    return guard_at(UNADAPTED, name) if live.endswith(MARKER) else live


class LiveGuardTests(unittest.TestCase):
    def test_migration_preserves_live_guards(self):
        live={name:(ROOT/'scripts'/name).read_bytes().decode('utf-8') for name in GUARDS}
        self.assertEqual(transform(live),live)


class GuardPlanTests(unittest.TestCase):
    def setUp(self):
        self.inputs={name:unadapted(name) for name in GUARDS}

    def test_extraction_guards_are_the_adapter_output(self):
        expected={name:guard_at(ADAPTED, name) for name in GUARDS}
        self.assertEqual(transform(self.inputs),expected)

    def test_transform_preserves_limits_and_uses_phase_inventory(self):
        result=transform(self.inputs)
        self.assertEqual(set(result),set(GUARDS))
        for name,text in result.items():
            with self.subTest(name=name):
                ast.parse(text)
                self.assertIn('html_source_inventory',text)
                self.assertTrue(text.endswith(MARKER))
        self.assertIn('transferred_growth', result['check_computed.py'])
        self.assertIn('installation', result['check_transitional.py'])
        layer_ast = ast.parse(result['check_layer_imports.py'])
        stage = next(ast.literal_eval(node.value) for node in layer_ast.body
                     if isinstance(node, ast.Assign)
                     and any(isinstance(target, ast.Name) and target.id == 'STAGE'
                             for target in node.targets))
        self.assertEqual(stage['font_facts'], 0)

    def test_transform_is_exactly_idempotent(self):
        after=transform(self.inputs)
        self.assertEqual(transform(after),after)

    def test_partial_adaptation_is_rejected(self):
        self.inputs[GUARDS[0]]=transform(self.inputs)[GUARDS[0]]
        with self.assertRaisesRegex(ValueError,'Partially adapted'):
            transform(self.inputs)

    def test_conventions_drift_is_rejected(self):
        self.inputs['check_conventions.py']=self.inputs['check_conventions.py'].replace(
            'from collections import defaultdict','from collections import defaultdict as other')
        # Remove the entire anchor; a prefix extension still matches by design.
        self.inputs['check_conventions.py']=self.inputs['check_conventions.py'].replace(
            'from collections import defaultdict','from collections import Counter')
        with self.assertRaisesRegex(ValueError,'expected one occurrence'):
            transform(self.inputs)

    def test_guard_drift_is_rejected(self):
        self.inputs['check_layer_imports.py']=self.inputs['check_layer_imports.py'].replace(
            'from rust_layer_exports import Exports','from rust_layer_exports import Renamed')
        with self.assertRaisesRegex(ValueError,'expected one exact replacement'):
            transform(self.inputs)

    def test_import_alias_drift_is_rejected(self):
        self.inputs['check_conventions.py']=self.inputs['check_conventions.py'].replace(
            'from collections import defaultdict','from collections import defaultdict as alias')
        with self.assertRaisesRegex(ValueError,'import source drift'):
            transform(self.inputs)

    def test_extra_definition_is_not_silently_removed(self):
        self.inputs['check_conventions.py']=self.inputs['check_conventions.py'].replace(
            '\n\nRULES =','\n\ndef upstream_helper():\n    return 7\n\nRULES =')
        with self.assertRaisesRegex(ValueError,'structure changed'):
            transform(self.inputs)

    def test_all_helpers_share_the_same_preflight_and_repeat_is_empty(self):
        with tempfile.TemporaryDirectory(prefix='guards-plan-') as folder:
            root=Path(folder)
            (root/'scripts').mkdir()
            for name,text in self.inputs.items():
                (root/'scripts'/name).write_bytes(text.encode('utf-8'))
            changes=plan(root,OUT)
            self.assertEqual(len(changes),len(GUARDS)+len(HELPERS))
            apply(root,changes)
            self.assertEqual(plan(root,OUT),[])
            for name in HELPERS:
                self.assertEqual((root/'scripts'/name).read_bytes(),(OUT/name).read_bytes())

if __name__=='__main__':
    unittest.main(verbosity=2)
