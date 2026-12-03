"""Rev54 regressions using physical file bytes and dispatch boundaries."""

import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from record_session.read import read_session
from record_session.report import build_summary


class RegressionTests(unittest.TestCase):
    def setUp(self):
        self.directory = TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "session.jsonl"

    def write(self, rows, format_version=2):
        prefix = [{"kind": "header", "format": format_version}, *rows]
        raw = b"".join((json.dumps(r) + "\n").encode() for r in prefix)
        end = {"kind": "end", "lines": len(prefix), "bytes": len(raw), "part": 0,
               "actions": sum(r["kind"] == "action" for r in rows)}
        self.path.write_bytes(raw + (json.dumps(end) + "\n").encode())
        return self.path.read_bytes().splitlines(keepends=True)

    def summary(self):
        return build_summary(read_session(self.path))

    def test_deleted_terminal_action_or_frame_is_incomplete(self):
        lines = self.write([{"kind": "frame", "seq": 1, "t": 10},
                            {"kind": "action", "seq": 2, "t": 11,
                             "action": "key", "key": "f9", "dispatch_id": "11000000"}])
        for removed in ((2,), (1, 2)):
            with self.subTest(removed=removed):
                self.path.write_bytes(b"".join(l for i, l in enumerate(lines) if i not in removed))
                result = self.summary()
                self.assertTrue(result["warnings"])
                self.assertEqual(result["evidence_status"], "incomplete")

    def test_missing_dispatch_never_claims_exact_series(self):
        self.write([{"kind": "action", "seq": 1, "t": 1, "action": "resize"},
                    {"kind": "frame", "seq": 3, "t": 50}])
        item = self.summary()["actions"][0]
        self.assertEqual(item["series_status"], "uncertain_evidence_gap")
        self.assertIsNone(item["series_frames"])

    def test_duplicate_end_and_data_after_end_are_flagged(self):
        lines = self.write([])
        for suffix in (lines[-1], b'{"kind":"load","t":30}\n'):
            self.path.write_bytes(b"".join(lines) + suffix)
            self.assertTrue(self.summary()["warnings"])

    def test_incomplete_utf8_tail_keeps_valid_prefix(self):
        self.write([{"kind": "load", "seq": 1, "t": 0}])
        with self.path.open("ab") as output:
            output.write(b'{"text":"\xe4\xb8')
        session = read_session(self.path)
        self.assertEqual(session["rows"][0]["kind"], "load")
        self.assertTrue(session["warnings"])

    def test_partial_overlap_includes_nonoverlapping_gpui_tail(self):
        self.write([{"kind": "frame", "seq": 1, "t": 9171.456,
                     "draw_start_t": 9021.096, "draw_ms": 146.805,
                     "present_ms": 3.555, "phases_ms": {"layout": 7923.512},
                     "phases_from_t": 1000, "draws": [1]},
                    {"kind": "rebuild", "seq": 2, "t": 9119.248, "draw": 1,
                     "phases_from_t": 1000, "phases_ms": {"layout": 7923.512}}])
        frame = self.summary()["slow_frames"][0]
        self.assertAlmostEqual(frame["work_lower_bound_ms"], 7975.720, places=3)
        self.assertGreaterEqual(frame["span_union_ms"], frame["work_lower_bound_ms"])

    def test_cpu_samples_use_dispatch_boundaries_and_open_last_series(self):
        self.write([*({"kind": "load", "t": t} for t in (30, 900, 1200)),
                    {"kind": "action", "t": 20, "action": "key", "dispatch_id": "1000000000", "input": {"start_t": 1000}},
                    {"kind": "action", "t": 21, "action": "key", "dispatch_id": "1100000000", "input": {"start_t": 1100}}])
        first, last = self.summary()["actions"]
        self.assertEqual(first["load_before"]["t"], 900)
        self.assertEqual(first["load_after"]["t"], 1200)
        self.assertEqual(last["series_status"], "open")
        self.assertIsNone(last["load_after"])

    def test_render_return_is_not_confirmed_presentation_and_reason_is_explicit(self):
        self.write([{"kind": "action", "t": 0, "action": "key", "dispatch_id": "0",
                     "response": {"total_ms": 200, "frame_t": 200}},
                    {"kind": "frame", "t": 200, "draw_ms": 1, "present_ms": 199}])
        result = self.summary()
        self.assertIsNone(result["actions"][0]["first_response_ms"])
        self.assertEqual(result["actions"][0]["render_return_proxy_ms"], 200)
        self.assertEqual(result["slow_frames"][0]["why"][0]["code"], "NO_REBUILD_REASON")

    def test_cpu_after_interval_cannot_straddle_right_boundary(self):
        self.write([{"kind": "load", "t": 9, "cpu_from_t": 0},
                    {"kind": "load", "t": 25, "cpu_from_t": 15},
                    {"kind": "load", "t": 35, "cpu_from_t": 25},
                    {"kind": "action", "t": 10, "action": "key", "dispatch_id": "10000000"},
                    {"kind": "action", "t": 20, "action": "key", "dispatch_id": "20000000"}])
        self.assertEqual(self.summary()["actions"][0]["load_after"]["t"], 35)

    def test_slow_repeat_submission_is_separate_with_missing_reason_code(self):
        self.write([{"kind": "repeat_present", "seq": 1, "t": 200,
                     "present_ms": 150, "presentation_status": "unconfirmed"}])
        result = self.summary()
        self.assertEqual(result["frames"], 0)
        self.assertEqual(result["slow_unpaired_submissions"][0]["why"][0]["code"],
                         "DRAW_TIMING_UNAVAILABLE")

    def test_lossless_rotation_and_empty_rotated_tail(self):
        lines = self.write([{"kind": "action", "seq": 1, "t": 1, "action": "key", "dispatch_id": "1000000"}])
        second = self.path.with_name("session.part1.jsonl")
        prefix = lines[:-1]
        more = [(json.dumps(r) + "\n").encode() for r in [
            {"kind": "header", "format": 2},
            {"kind": "cut", "part": 1, "dropped_lines": 0, "dropped_bytes": 0}]]
        end = {"kind": "end", "part": 1, "lines": len(prefix + more),
               "bytes": sum(map(len, prefix + more)), "actions": 1, "last_seq": 1}
        self.path.write_bytes(b"".join(prefix))
        second.write_bytes(b"".join(more) + (json.dumps(end) + "\n").encode())
        self.assertEqual(self.summary()["evidence_status"], "complete")
        second.write_bytes(b"")
        session = read_session(self.path)
        self.assertEqual(session["rows"][0]["seq"], 1)
        self.assertEqual(session["completeness"], "interrupted")

    def test_exact_ns_dispatch_boundaries_and_non_dispatch_rows(self):
        rows = [
            {"kind": "action", "t": 10, "action": "move", "dispatch_id": "10000100", "input": {"start_t": 10}},
            {"kind": "action", "t": 10, "action": "hover", "derived": True, "dispatch_id": "10000100", "input": {"start_t": 10}},
            {"kind": "action", "t": 10, "action": "move", "dispatch_id": "10000400", "input": {"start_t": 10}},
            {"kind": "frame", "t": 16, "draw_start_t": 15},
            {"kind": "action", "t": 20, "action": "key", "dispatch_id": "20000000", "input": {"start_t": 20}},
            {"kind": "action", "t": 30, "action": "resize", "origin": {"kind": "autonomous", "source": "window_geometry", "at_ns": "30000000"}},
            {"kind": "action", "t": 40, "action": "key", "key": "f9", "dispatch_id": "40000000"}]
        for row in rows:
            if row.get("dispatch_id"):
                row["origin"] = {"kind": "dispatch", "id": row["dispatch_id"]}
        self.write(rows, format_version=3)
        result = self.summary()
        self.assertEqual(result["dispatches"], 4)
        self.assertEqual(result["actions_without_dispatch"], 1)
        self.assertEqual([a["series_frames"] for a in result["actions"][:3]], [0, 0, 1])

    def test_unknown_draw_submission_is_not_counted_as_repeat(self):
        self.write([{"kind": "present_without_draw", "t": 200, "present_ms": 150}])
        result = self.summary()
        self.assertEqual(result["repeat_submissions"], [])
        self.assertEqual(len(result["unpaired_submissions"]), 1)
        self.assertEqual(result["slow_unpaired_submissions"][0]["why"][0]["code"], "DRAW_TIMING_UNAVAILABLE")

    def test_cpu_after_skips_empty_sample_but_keeps_nearest_memory(self):
        self.write([{"kind": "action", "t": 1, "action": "move", "dispatch_id": "1000000"},
                    {"kind": "action", "t": 2, "action": "key", "dispatch_id": "2000000"},
                    {"kind": "load", "t": 3, "cpu_core_pct": None, "private_bytes": 7},
                    {"kind": "load", "t": 5, "cpu_from_t": 3, "cpu_core_pct": 25}])
        item = self.summary()["actions"][0]
        self.assertEqual(item["load_after"]["cpu_core_pct"], 25)
        self.assertEqual(item["memory_after"]["private_bytes"], 7)


if __name__ == "__main__":
    unittest.main()
