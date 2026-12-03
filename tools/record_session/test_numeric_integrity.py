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
    def test_native_wheel_and_hover_shapes_remain_valid(self):
        from record_session.numeric import invalid_numeric
        for unit in ("px", "lines"):
            row = {"delta": {unit: [-1.5, 2]}, "at": [10, 20], "out": False}
            self.assertIsNone(invalid_numeric(row))
            for value in (None, True, "2", {}, [], [1]):
                with self.subTest(unit=unit, value=value):
                    row["delta"][unit] = [value, 2]
                    self.assertEqual(invalid_numeric(row), f"delta.{unit}.0")

    def test_every_numeric_field_is_checked_before_arithmetic(self):
        rows = [
            {"kind": "action", "action": "key", "t": 1, "dispatch_id": "1000000"},
            {"kind": "frame", "t": 2, "seq": 1, "draw_start_t": 1,
             "draw_end_t": 2, "present_start_t": 2, "phases_from_t": 1,
             "draw_ms": 1, "present_ms": 0.5, "dirty_to_present_ms": 1,
             "phases_ms": {"layout": 1}, "draws": [1],
             "invalidated_by": [{"by": "input", "inputs": 1, "actions": 1,
                                 "candidates": 1, "dispatches": 1},
                                {"by": "panel", "ticks": 1}],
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
                          10 ** rng.randint(25, 120), [1], [], {}, {"value": 1}]
                if path[-1] not in ("phases_from_t", "dirty_to_present_ms", "cpu_core_pct",
                                    "private_bytes", "working_bytes", "cpu_from_t", "cpu_until_t"):
                    values.append(None)
                if path[-1] != "t" and not (isinstance(path[-1], str) and path[-1].endswith("_t")):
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

    def test_original_decimal_digits_are_not_discarded(self):
        for literal, timestamp in (("0.11100000000000000001", "111000"),
                                   ("1e-400", "0")):
            with self.subTest(literal=literal):
                row = ('{"kind":"action","action":"open","t":' + literal
                       + ',"origin":{"kind":"autonomous","source":"file_watcher",'
                       '"at_ns":"' + timestamp + '"},"dispatch_id":null}')
                prefix = '{"kind":"header","format":3}\n' + row + '\n'
                end = {"kind": "end", "lines": 2, "bytes": len(prefix.encode()),
                       "part": 0, "actions": 1}
                self.path.write_text(prefix + json.dumps(end) + '\n', encoding="utf-8")
                result = subprocess.run([sys.executable, "-I",
                                         str(Path(__file__).parents[1] / "record-session.py"),
                                         str(self.path), "--json"], capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                summary = json.loads(result.stdout)
                self.assertEqual(summary["counts_status"], "surviving_evidence_only")
                self.assertTrue(any("session.jsonl:2:" in w for w in summary["warnings"]))
