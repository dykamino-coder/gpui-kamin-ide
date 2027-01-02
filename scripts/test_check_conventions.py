"""Language, layer boundaries and committed-tree size ratchet regressions."""

import argparse
from contextlib import redirect_stdout
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_conventions as conventions


WORD = "".join(map(chr, (0x0442, 0x0435, 0x043A, 0x0441, 0x0442)))


class EnglishOnlyTests(unittest.TestCase):
    def test_cyrillic_in_engine_paths_is_reported(self):
        text = "// " + WORD
        for path in ("crates/html/src/layout/mod.rs", "crates/html-style/src/lib.rs",
                     "vendor/gpui/src/scene.rs", "vendor/taffy/src/lib.rs",
                     "scripts/memprof.py", "scripts/wpt_context.py", "docs/memprof.md"):
            self.assertTrue(conventions.cyrillic_added(path, text), path)

    def test_letters_a_vendored_crate_quotes_are_data(self):
        for text in (f'find("{WORD}");', f"let c = '{WORD[0]}';", f"/// such as `{WORD}`."):
            self.assertFalse(conventions.cyrillic_added("vendor/gpui-base/src/a.rs", text), text)
        self.assertTrue(conventions.cyrillic_added("vendor/gpui/src/a.rs", f'f("a"); // {WORD} "b"'))
        self.assertTrue(conventions.cyrillic_added("crates/html/src/a.rs", f'find("{WORD}");'))

    def test_only_a_date_is_a_journal(self):
        journal = next(rule[1] for rule in conventions.RULES if rule[0].startswith("5 journal"))
        self.assertRegex("// measured (26.12)", journal)
        self.assertNotRegex("// the same count (85.68 against 85.68001)", journal)

    def test_english_text_and_other_paths_pass(self):
        self.assertFalse(conventions.cyrillic_added("crates/html/src/lib.rs", "// layout text"))
        for path in ("crates/shell/src/main.rs", "extensions/claude-bridge/server/src/a.ts",
                     "vendor/gpui-component/src/lib.rs", "vendor/gpui-kaminide.patch",
                     "scripts/check_event_routing.py", "docs/guide.md"):
            self.assertFalse(conventions.cyrillic_added(path, WORD), path)


class CommittedTreeTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="bridge-ratchet-")
        self.addCleanup(self.directory.cleanup)
        self.repo = Path(self.directory.name)
        self.git("init", "-q")
        self.patch = patch.object(conventions, "REPO", self.repo)
        self.patch.start()
        self.addCleanup(self.patch.stop)

    def git(self, *args):
        return subprocess.check_output(
            ["git", "-C", str(self.repo), "-c", "user.name=Ratchet Test",
             "-c", "user.email=test@example.invalid", *args], stderr=subprocess.PIPE
        ).decode().strip()

    def write(self, path, lines, header=""):
        target = self.repo / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(header + "".join(f"// line {n}\n" for n in range(lines)), encoding="utf-8")

    def commit(self):
        self.git("add", ".")
        self.git("commit", "-qm", "fixture", "--allow-empty")
        return self.git("rev-parse", "HEAD")

    def check(self, base, head, expected, detail=""):
        output = io.StringIO()
        with redirect_stdout(output):
            result = conventions.check(argparse.Namespace(base=base, head=head, dup_min=4))
        self.assertEqual(result, expected, output.getvalue())
        self.assertIn(detail, output.getvalue())
        return output.getvalue()

    def test_shell_ui_cannot_import_state_even_inside_tests(self):
        base = self.commit()
        path = "crates/shell/src/ui/picker.rs"
        for prefix in ("", "#[cfg(test)]\nmod tests {\n"):
            self.write(path, 0, "//! Picker.\n" + prefix + "use crate::state::drag_flag;\n")
            self.check(base, self.commit(), 1, "shell UI layer: state dependency")

    def test_shell_ui_checks_unchanged_files_and_multiline_groups(self):
        path = "crates/shell/src/ui/dialog.rs"
        self.write(path, 0, """use crate::{
            ui::ds::state, root::{RootView as Window, TERM_CELL_W},
            state as model,
        };
        fn view() { crate::root::open(); }
        """)
        head = self.commit()
        self.write(path, 0)
        output = self.check(head, head, 1, path)
        for detail in ("root::RootView", "root::TERM_CELL_W", "line 3: state", "root::open"):
            self.assertIn(detail, output)
        self.assertIn("SUMMARY rules=4", output)

    def test_shell_ui_known_reference_is_not_a_file_exemption(self):
        path = "crates/shell/src/ui/term_find.rs"
        known = "use crate::root::RootView;\n"
        self.write(path, 0, known)
        base = self.commit()
        self.check(base, base, 0)
        self.write(path, 0, known * 2 + "use crate::{state::model, root::Other};\n")
        self.check(base, self.commit(), 1, "SUMMARY rules=3")

    def test_shell_ui_accepts_neutral_helpers_and_state_in_comments(self):
        base = self.commit()
        self.write("crates/shell/src/ui/picker.rs", 0,
                   "//! Picker.\n// Moved from crate::state::drag_flag.\nuse crate::drag_flag;\n"
                   'const EXAMPLE: &str = "crate::root::RootView"; /* use crate::{state}; */\n')
        self.write("crates/shell/src/state/picker.rs", 0,
                   "//! Picker.\nuse crate::state::layout_flags;\n")
        self.check(base, self.commit(), 0)

    def test_batch_reads_binary_lengths_across_mixed_changes(self):
        root = "extensions/claude-bridge/server/src/"
        first = root + "a space.ts"
        last = root + "z.tsx"
        self.write(first, 300, "// " + WORD + "\n")
        self.write(last, 270)
        base = self.commit()
        self.write(first, 301, "// " + WORD + "\n")
        self.write(root + "b empty.ts", 0)
        self.write(root + "c.ts", 20000, "// @generated\n")
        self.write(root + "d.ts", 251)
        self.write(last, 271)
        head = self.commit()
        with patch.object(conventions, "git", wraps=conventions.git) as run:
            found = list(conventions.bridge_size_debt(base, head))
        self.assertEqual([(name, size) for _, name, size in found],
                         [(first, "301 -> 302"), (root + "d.ts", "0 -> 251"), (last, "270 -> 271")])
        self.assertFalse(any(call.args[0] == "show" for call in run.call_args_list))

    def test_new_file_boundary_for_all_bridge_roots_and_tsx(self):
        base = self.commit()
        for part, suffix in (("server/src", "ts"), ("extension/src", "ts"), ("webview/src", "tsx"),
                             ("workspace/src", "ts"), ("packages/contracts", "ts"),
                             ("packages/browser-client/src", "tsx"), ("packages/host/main", "ts")):
            path = f"extensions/claude-bridge/{part}/new.{suffix}"
            self.write(path, 250)
            self.check(base, self.commit(), 0)
            self.write(path, 251)
            self.check(base, self.commit(), 1, f"{path}: 0 -> 251")
            self.write(path, 250)
            self.commit()

    def test_existing_oversized_file_cannot_grow_but_can_change_or_shrink(self):
        path = "extensions/claude-bridge/server/src/legacy.ts"
        self.write(path, 300)
        base = self.commit()
        self.check(base, base, 0, "SUMMARY rules=0")
        self.write(path, 301)
        self.check(base, self.commit(), 1, f"{path}: 300 -> 301")
        self.write(path, 300, "// changed")
        self.check(base, self.commit(), 0)
        self.write(path, 299)
        self.check(base, self.commit(), 0)

    def test_tests_generated_and_other_roots_are_excluded(self):
        base = self.commit()
        for relative in ("x.test.ts", "x.spec.tsx", "x.test-support.ts", "tests/x.ts",
                         "test/x.ts", "__tests__/x.tsx", "__mocks__/x.ts", "fixtures/x.ts",
                         "__fixtures__/x.ts", "test-fixtures/x.ts", "generated/x.ts",
                         "__generated__/x.ts", "x.generated.ts", "x.gen.tsx"):
            self.write("extensions/claude-bridge/webview/src/" + relative, 300)
        for path in ("extensions/claude-bridge/webview/shared/types.ts", "src/other.ts",
                     "extensions/claude-bridge/workspace/outside.ts"):
            self.write(path, 300)
        for part in ("workspace/src", "packages/client"):
            for relative in ("examples/x.ts", "tests/x.ts", "x.spec.tsx", "generated/x.ts",
                             "src/x.test.ts", "dist/x.d.ts", "node_modules/lib/index.ts"):
                self.write(f"extensions/claude-bridge/{part}/{relative}", 300)
            self.write(f"extensions/claude-bridge/{part}/auto.ts", 300, "// DO NOT EDIT\n")
        self.write("extensions/claude-bridge/packages/test-support/mock.ts", 300)
        self.write("extensions/claude-bridge/server/src/auto.ts", 300, "// @generated\n")
        self.write("extensions/claude-bridge/server/src/auto2.ts", 300, "/* Code generated by tool. */\n")
        self.check(base, self.commit(), 0)

    def test_handwritten_declarations_and_generated_mentions_count(self):
        base = self.commit()
        path = "extensions/claude-bridge/extension/src/handwritten.d.ts"
        self.write(path, 251)
        self.check(base, self.commit(), 1, f"{path}: 0 -> 251")
        self.write(path, 250)
        self.write("extensions/claude-bridge/extension/src/ordinary.ts", 251,
                   "// Handles generated files.\n")
        self.check(base, self.commit(), 1, "ordinary.ts: 0 -> 252")

    def test_rename_preserves_debt_and_still_rejects_growth(self):
        old = "extensions/claude-bridge/server/src/old.ts"
        new = "extensions/claude-bridge/server/src/new.ts"
        self.write(old, 300)
        base = self.commit()
        (self.repo / old).rename(self.repo / new)
        self.check(base, self.commit(), 0)
        self.write(new, 301)
        self.check(base, self.commit(), 1, "new.ts: 300 -> 301")
        (self.repo / new).unlink()
        self.check(base, self.commit(), 0)

    def test_moving_test_to_production_does_not_inherit_exemption(self):
        old = "extensions/claude-bridge/server/src/old.test.ts"
        new = "extensions/claude-bridge/server/src/new.ts"
        self.write(old, 300)
        base = self.commit()
        (self.repo / old).rename(self.repo / new)
        self.check(base, self.commit(), 1, "new.ts: 0 -> 300")

    def test_bridge_moves_retain_only_production_debt(self):
        bridge = "extensions/claude-bridge/"
        old = bridge + "server/src/session.ts"
        shared = bridge + "packages/host/session.ts"
        example = bridge + "packages/client/examples/demo.ts"
        workspace = bridge + "workspace/src/demo.ts"
        self.write(old, 300)
        self.write(example, 270)
        base = self.commit()
        self.write(shared, 300)
        (self.repo / old).unlink()
        self.check(base, self.commit(), 0)
        self.write(shared, 301)
        self.write(workspace, 270)
        (self.repo / example).unlink()
        output = self.check(base, self.commit(), 1, f"{shared}: 300 -> 301")
        self.assertIn(f"{workspace}: 0 -> 270", output)

    def test_working_tree_edits_do_not_affect_committed_check(self):
        path = "extensions/claude-bridge/server/src/committed.ts"
        self.write(path, 250)
        base = self.commit()
        self.write(path, 251)
        self.check(base, base, 0)


if __name__ == "__main__":
    unittest.main()
