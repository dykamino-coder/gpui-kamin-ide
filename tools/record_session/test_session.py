"""Evidence joins, interval boundaries, rotation loss and interrupted writes."""

import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from record_session.read import read_session
from record_session.report import build_summary, summarize


class SessionTests(unittest.TestCase):
    def setUp(self):
        self.directory = TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "session-test.jsonl"
        self.header = {"kind": "header", "format": 2, "page": "fixture"}

    def write(self, rows, path=None):
        path = path or self.path
        path.write_text("".join(json.dumps(r) + "\n" for r in [self.header, *rows]),
                        encoding="utf-8")
        return path

    def test_response_uses_join_and_series_does_not_claim_causality(self):
        self.write([
            {"kind": "load", "t": 0, "cpu_core_pct": 10, "private_bytes": 1048576},
            {"kind": "action", "seq": 1, "t": 10, "action": "wheel",
             "target": {"tag": "main", "text": "مرحبا • 世界"}, "input": {"start_t": 9},
             "response": {"total_ms": 12, "frame_t": 21}},
            {"kind": "action", "seq": 2, "t": 11, "action": "hover",
             "input": {"start_t": 9}, "no_response": "no_invalidation"},
            {"kind": "frame", "seq": 3, "t": 21, "draw_start_t": 12,
             "phases_ms": {"style": 120, "layout": 5}, "draw_ms": 20,
             "present_ms": 2, "draws": [7, 8]},
            {"kind": "rebuild", "seq": 4, "t": 20, "draw": 7, "cause": "wheel",
             "miss": "viewport", "top": "layout"},
            {"kind": "action", "seq": 5, "t": 30, "action": "resize"},
            {"kind": "frame", "seq": 6, "t": 40, "draw_start_t": 30,
             "phases_ms": {"layout": 3}, "draw_ms": 4, "present_ms": 1},
            {"kind": "load", "t": 50, "cpu_core_pct": 20, "private_bytes": 2097152},
            {"kind": "end"},
        ])
        session = read_session(self.path)
        result = build_summary(session)
        wheel, hover, resize = result["actions"]
        self.assertEqual(wheel["first_response_ms"], 12)
        self.assertIsNone(hover["first_response_ms"])
        self.assertEqual(wheel["series_frames"], 1)
        self.assertEqual(hover["worst_frame"], wheel["worst_frame"])
        self.assertEqual(resize["worst_frame"]["t"], 40)
        self.assertEqual(wheel["worst_frame"]["work_ms"], 127)
        self.assertEqual(wheel["load_before"]["t"], 0)
        self.assertEqual(wheel["load_after"]["t"], 50)
        self.assertEqual(result["slow_frames"][0]["why"][0]["cause"], "wheel")
        self.assertIsNone(result["slow_frames"][0]["why"][1]["cause"])
        self.assertEqual(wheel["target"]["element"]["text"], "مرحبا • 世界")
        self.assertEqual(len(result["slow_frames"]), 1)
        self.assertIn("CPU=20.000", summarize(session))
        self.assertEqual(json.loads(summarize(session, True))["frames"], 2)

    def test_rotation_from_any_part_reports_absent_prefix_and_truncated_tail(self):
        second = self.path.with_name("session-test.part2.jsonl")
        third = self.path.with_name("session-test.part3.jsonl")
        self.write([{"kind": "cut", "part": 2, "dropped_lines": 20},
                    {"kind": "action", "seq": 21, "t": 10, "action": "key"}], second)
        self.write([{"kind": "frame", "seq": 23, "t": 11}], third)
        with third.open("a", encoding="utf-8") as output:
            output.write('{"kind":')
        session = read_session(third)
        warnings = "\n".join(session["warnings"])
        self.assertEqual(len(session["files"]), 2)
        for expected in ("Earlier rotation", "Missing sender seq 22..22",
                         "incomplete final JSON", "NO end line", '"cut"'):
            self.assertIn(expected, warnings)
        action = build_summary(session)["actions"][0]
        self.assertIsNone(action["load_before"])
        self.assertIsNone(action["load_after"])
        self.assertEqual(action["target"]["source"], "not recorded")

    def test_bad_header_complete_json_and_sequence_fail_clearly(self):
        for text in ('{"kind":"header","format":1}\n',
                     json.dumps(self.header) + "\n{bad}\n",
                     json.dumps(self.header) + '\n{"kind":"load","t":1,"seq":2}\n'
                     '{"kind":"load","t":2,"seq":1}\n'):
            with self.subTest(text=text):
                self.path.write_text(text, encoding="utf-8")
                with self.assertRaises(ValueError):
                    read_session(self.path)

    def test_root_span_and_dirty_wait_are_in_slow_list_even_with_short_draw(self):
        self.write([{"kind": "frame", "t": 200, "draw_start_t": 195,
                     "draw_ms": 4, "phases_from_t": 50},
                    {"kind": "frame", "t": 400, "draw_start_t": 395,
                     "draw_ms": 4, "dirty_to_present_ms": 101}, {"kind": "end"}])
        self.assertEqual([f["slow_ms"] for f in build_summary(read_session(self.path))["slow_frames"]],
                         [150, 101])


if __name__ == "__main__":
    unittest.main()
