"""Field/type admission keeps the CLI alive and timestamps mutually consistent."""

import json
from pathlib import Path
import subprocess
import sys
import unittest

from test_regressions import RegressionTests


class AdmissionTests(unittest.TestCase):
    setUp = RegressionTests.setUp
    write = RegressionTests.write
    summary = RegressionTests.summary

    def test_consumed_structures_cross_wrong_types(self):
        fields = {
            "draw_start_id": "1000000", "draws": [1],
            "root_intervals": [{"start_t": 1, "end_t": 2}],
            "invalidated_by": [{"by": "input"}], "phases_ms": {"layout": 1},
        }
        wrong = [None, True, 1, "invalid", [], {}, [None], [1], [True], ["1"], [[]]]
        for field, valid in fields.items():
            for value in wrong:
                if field == "phases_ms" and value in (None, {}):
                    continue
                if field in ("draws", "root_intervals", "invalidated_by") and value == []:
                    continue
                if field == "draws" and value == [1] and type(value[0]) is int:
                    continue
                with self.subTest(field=field, value=value):
                    self.write([{"kind": "action", "t": 0, "action": "key", "dispatch_id": "0"},
                                {"kind": "frame", "t": 2, field: value}])
                    summary = self.summary()
                    self.assertEqual(len(summary["actions"]), 1)
                    self.assertEqual(summary["counts_status"], "surviving_evidence_only")
                    self.assertTrue(any("session.jsonl:3:" in w for w in summary["warnings"]))
                    result = subprocess.run([sys.executable, "-I",
                                             str(Path(__file__).parents[1] / "record-session.py"),
                                             str(self.path), "--json"], capture_output=True, text=True)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(json.loads(result.stdout)["counts_status"], "surviving_evidence_only")

    def test_nested_action_containers_are_admitted_before_lookup(self):
        for field in ("response", "input"):
            for value in (True, 1, "1", [], [1]):
                with self.subTest(field=field, value=value):
                    self.write([{"kind": "action", "action": "key", "t": 1,
                                 "dispatch_id": "1000000", field: value}])
                    summary = self.summary()
                    self.assertNotEqual(summary["counts_status"], "exact")
                    self.assertTrue(any("session.jsonl:2:" in w for w in summary["warnings"]))

    def test_contradictory_action_and_draw_times_warn(self):
        for row in (
            {"kind": "action", "t": 2, "action": "resize",
             "origin": {"kind": "autonomous", "source": "window_geometry",
                        "at_ns": "8796093022208000000"}},
            {"kind": "frame", "t": 202, "draw_start_t": 201, "draw_start_id": "0"},
        ):
            with self.subTest(row=row):
                self.write([{"kind": "action", "t": 1, "action": "release",
                             "dispatch_id": "1000000"}, row], format_version=3)
                summary = self.summary()
                self.assertNotEqual(summary["counts_status"], "exact")
                self.assertTrue(any("session.jsonl:3:" in w for w in summary["warnings"]))


if __name__ == "__main__":
    unittest.main()
