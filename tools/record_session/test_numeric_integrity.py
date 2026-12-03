"""Corrupt numbers cannot poison healthy rows or escape the CLI as exceptions."""

import json
from pathlib import Path
import random
import subprocess
import sys

from test_regressions import RegressionTests
from record_session.report import summarize
from record_session.read import read_session


class NumericIntegrityTests(RegressionTests):
    def test_every_numeric_field_is_checked_before_arithmetic(self):
        rows = [
            {"kind": "action", "action": "key", "t": 1, "dispatch_id": "1000000"},
            {"kind": "frame", "t": 2, "seq": 1, "draw_start_t": 1,
             "draw_ms": 1, "present_ms": 0.5, "dirty_to_present_ms": 1,
             "phases_ms": {"layout": 1}, "draws": [1],
             "root_intervals": [{"draw": 1, "start_t": 1, "end_t": 2,
                                 "phases_ms": {"layout": 1}}]},
            {"kind": "load", "t": 3, "cpu_core_pct": 10, "private_bytes": 4096,
             "working_bytes": 8192, "cpu_from_t": 2, "cpu_until_t": 3},
        ]

        def paths(value, path=()):
            if isinstance(value, dict):
                for k, v in value.items():
                    yield from paths(v, (*path, k))
            elif isinstance(value, list):
                for k, v in enumerate(value):
                    yield from paths(v, (*path, k))
            elif isinstance(value, (int, float)):
                yield path

        rng = random.Random(138107)
        for index, row in enumerate(rows):
            for path in paths(row):
                values = ["NaN", "1e308", True, 1e308, float("nan"), float("inf"), -1e308,
                          10 ** rng.randint(25, 120)]
                if path[-1] not in ("t", "draw_start_t", "start_t", "end_t", "cpu_from_t", "cpu_until_t"):
                    values.append(-1)
                for value in values:
                    with self.subTest(path=path, value=str(value)[:30]):
                        changed = json.loads(json.dumps(rows))
                        target = changed[index]
                        for key in path[:-1]:
                            target = target[key]
                        target[path[-1]] = value
                        self.write(changed)
                        summary = self.summary()
                        self.assertNotEqual(summary["counts_status"], "exact")
                        self.assertTrue(any(f"session.jsonl:{index + 2}:" in w
                                            for w in summary["warnings"]))
                        self.assertEqual(summary["frames"], 0 if index == 1 else 1)
                        json.loads(summarize(read_session(self.path), True))
        # Exercise the executable contract as well as the report API.
        result = subprocess.run([sys.executable, "-I", str(Path(__file__).parents[1] / "record-session.py"),
                                 str(self.path), "--json"], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotEqual(json.loads(result.stdout)["counts_status"], "exact")
