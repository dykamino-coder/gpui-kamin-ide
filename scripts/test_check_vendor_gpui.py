"""Exercise the standalone warmer without launching Rust."""

import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import check_vendor_gpui as gpui


def report(index):
    directory = f"debug/build/fork/{index:016x}/out"
    messages = [
        {"reason": "compiler-artifact", "fresh": index % 2 == 0,
         "filenames": [directory + "/lib.rmeta"]},
        {"reason": "build-script-executed", "out_dir": directory},
        {"reason": "build-finished", "success": True},
    ]
    return b"".join(json.dumps(m).encode() + b"\n" for m in messages) + b'{"test":"ok"}\n'


class StandaloneTests(unittest.TestCase):
    def test_union_includes_checks_tests_and_every_filter(self):
        manifest = gpui.root_manifest()
        features = gpui.crate_features(manifest)
        commands = []

        def launch(command, **kwargs):
            commands.append(command)
            process = MagicMock(returncode=0)
            process.__enter__.return_value = process
            process.stdout = io.BytesIO(report(len(commands)))
            return process

        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "Cargo.lock").touch()
            for crate in features:
                (root / "vendor" / crate).mkdir(parents=True)
            live = root / "live.jsonl"
            with (patch.object(gpui, "ROOT", root),
                  patch.object(gpui, "root_manifest", return_value=manifest),
                  patch.object(subprocess, "Popen", side_effect=launch),
                  patch.object(sys, "argv", ["check", "--live-output", str(live)]),
                  patch.object(sys, "stdout") as stdout):
                self.assertEqual(gpui.main(), 0)
            self.assertEqual(stdout.buffer.write.call_count, len(commands))
            self.assertFalse(list(root.glob("vendor/*/Cargo.lock")))
            self.assertEqual([c[-1] for c in commands if "--" in c], gpui.TEST_FILTERS["gpui-windows"])
            for crate, flags in features.items():
                runs = [c for c in commands if str(root / "vendor" / crate / "Cargo.toml") in c]
                if crate not in gpui.TEST_FILTERS:
                    self.assertEqual([c[1] for c in runs], ["check", "test"])
                for command in runs:
                    self.assertIn("--message-format=json-render-diagnostics", command[:3])
                    self.assertEqual(command[command.index("--features") + 1], flags)
            messages = [json.loads(line) for line in live.read_bytes().splitlines()]
            self.assertEqual([m["out_dir"] for m in messages[1::2]],
                             [f"debug/build/fork/{i:016x}/out" for i in range(1, len(commands) + 1)])
            self.assertEqual({m["fresh"] for m in messages[::2]}, {True, False})

    def test_incomplete_reports_and_test_failure_block_pruning(self):
        with patch.object(sys, "stdout"):
            for stream in [b"", report(1).splitlines(keepends=True)[0],
                           b'{"reason":"build-finished","success":true}\n']:
                self.assertFalse(gpui.collect_units(io.BytesIO(stream), io.BytesIO()))
            options = MagicMock()
            with patch.object(subprocess, "Popen") as launch:
                process = launch.return_value.__enter__.return_value
                process.stdout = io.BytesIO(report(1))
                process.returncode = 101
                with self.assertRaises(subprocess.CalledProcessError):
                    gpui.cargo(options, "test")

    def test_partial_checks_cannot_supply_the_cache(self):
        for option in ["--no-test", "gpui"]:
            with (patch.object(sys, "argv", ["check", "--live-output", "unused", option]),
                  patch.object(sys, "stderr"), self.assertRaises(SystemExit)):
                gpui.main()
