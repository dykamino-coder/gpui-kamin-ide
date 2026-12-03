"""Action windows retain precision independently of the session audit."""

from test_regressions import RegressionTests
from itertools import product


class IntervalTests(RegressionTests):
    def test_action_identity_requires_structural_proof(self):
        inputs = ({}, {"input": None}, {"input": {"start_t": 1}})
        identities = ({}, {"dispatch_id": None}, {"dispatch_id": "1000000"})
        actions = ("key", "move", "hover", "press", "release", "wheel", "open", "resize", "unknown")
        for action, inp, identity, version in product(actions, inputs, identities, (1, 2, 3)):
            with self.subTest(action=action, input=inp, identity=identity, version=version):
                row = {"kind": "action", "t": 1, "action": action, **inp, **identity}
                self.write([row], format_version=version)
                if version == 1:
                    with self.assertRaises(ValueError):
                        self.summary()
                elif version == 2 and identity.get("dispatch_id") is not None:
                    result = self.summary()
                    self.assertEqual(result["counts_status"], "exact")
                    self.assertEqual(result["dispatches"], int(bool(identity.get("dispatch_id"))))
                else:
                    result = self.summary()
                    self.assertNotEqual(result["counts_status"], "exact")
                    self.assertTrue(any("session.jsonl:2:" in w for w in result["warnings"]))

    def test_reviewed_legacy_f9_rows_are_uncertain_regardless_of_reason(self):
        for t, draw in ((51252.170, 14), (47094.220, 9)):
            for reason in (None, "the session ended before a frame presented its draw", "other text"):
                with self.subTest(t=t, reason=reason):
                    self.write([{"kind": "action", "t": t, "action": "key", "key": "f9",
                                 "draw": draw, "dispatch_id": None, "input": None,
                                 "response": None, "no_response": reason}])
                    result = self.summary()
                    self.assertNotEqual(result["counts_status"], "exact")
                    self.assertEqual(len(result["actions"]), 1)
                    self.assertTrue(any("session.jsonl:2:" in w for w in result["warnings"]))

    def test_frame_boundary_retains_nanoseconds(self):
        self.write([{"kind": "action", "t": 1, "action": "move", "dispatch_id": "1000001"},
                    {"kind": "frame", "t": 2, "draw_start_t": 1, "draw_start_id": "1000001"},
                    {"kind": "action", "t": 1, "action": "move", "dispatch_id": "1000002"}])
        self.assertEqual(self.summary()["actions"][0]["series_frames"], 1)

    def test_checkpoint_frontier_retains_nanoseconds(self):
        lines = self.write([{"kind": "action", "t": 1, "action": "move", "dispatch_id": "1000001"},
                            {"kind": "action", "t": 1, "action": "move", "dispatch_id": "1000002"},
                            {"kind": "checkpoint", "t": 1, "from_ns": "1000002"}])
        self.path.write_bytes(b"".join(lines[:-1]))
        self.assertEqual(self.summary()["actions"][0]["series_frames"], 0)
        self.assertIsNone(self.summary()["actions"][1]["series_frames"])

    def test_no_work_skip_does_not_destroy_exact_series(self):
        self.write([{"kind": "action", "t": 1, "action": "resize", "origin": {"kind": "autonomous", "source": "window_geometry", "at_ns": "1000000"}},
                    {"kind": "frame", "t": 5},
                    {"kind": "skipped", "t": 6, "frames": 1,
                     "lost_entries": 0, "draws_past_bound": 0},
                    {"kind": "action", "t": 10, "action": "resize", "origin": {"kind": "autonomous", "source": "window_geometry", "at_ns": "10000000"}}], format_version=3)
        summary = self.summary()
        self.assertEqual(summary["warnings"], [])
        self.assertEqual(summary["actions"][0]["series_frames"], 1)

    def test_proven_late_gap_preserves_earlier_closed_interval(self):
        self.write([{"kind": "action", "t": 1, "action": "resize", "origin": {"kind": "autonomous", "source": "window_geometry", "at_ns": "1000000"}},
                    {"kind": "frame", "t": 5},
                    {"kind": "action", "t": 10, "action": "resize", "origin": {"kind": "autonomous", "source": "window_geometry", "at_ns": "10000000"}},
                    {"kind": "skipped", "t": 30, "from_t": 20,
                     "lost_entries": 1, "draws_past_bound": 0}], format_version=3)
        summary = self.summary()
        self.assertEqual(summary["completeness"], "lost")
        self.assertEqual(summary["actions"][0]["series_frames"], 1)
        self.assertIsNone(summary["actions"][1]["series_frames"])

    def test_interrupted_tail_preserves_closed_prefix(self):
        lines = self.write([{"kind": "action", "t": 1, "action": "resize", "origin": {"kind": "autonomous", "source": "window_geometry", "at_ns": "1000000"}},
                            {"kind": "frame", "t": 5},
                            {"kind": "action", "t": 10, "action": "resize", "origin": {"kind": "autonomous", "source": "window_geometry", "at_ns": "10000000"}},
                            {"kind": "checkpoint", "t": 10}], format_version=3)
        self.path.write_bytes(b"".join(lines[:-1]) + b'{"kind":')
        summary = self.summary()
        self.assertEqual(summary["actions"][0]["series_frames"], 1)
        self.assertIsNone(summary["actions"][1]["series_frames"])

    def test_legacy_input_without_exact_identity_preserves_summary(self):
        self.write([{"kind": "action", "t": 1, "action": "move",
                     "input": {"start_t": 1, "end_t": 2}}])
        result = self.summary()
        self.assertEqual(len(result["actions"]), 1)
        self.assertNotEqual(result["counts_status"], "exact")
        self.assertTrue(any("session.jsonl:2:" in w for w in result["warnings"]))

    def test_legacy_repeat_is_not_proven_repeat(self):
        self.write([{"kind": "repeat_present", "t": 200, "present_ms": 150}])
        summary = self.summary()
        self.assertEqual(summary["repeat_submissions"], [])
        self.assertEqual(len(summary["unpaired_submissions"]), 1)

    def test_legacy_unfinished_f9_without_identity_preserves_summary(self):
        # The complete action row from an earlier accepted format 2 recording.
        self.write([{"t": 210237.968, "kind": "action", "action": "key", "key": "f9",
                     "draw": 65, "dispatch_id": None, "input": None, "response": None,
                     "no_response": "dispatch journal entry unavailable", "seq": 397}])
        result = self.summary()
        self.assertEqual(len(result["actions"]), 1)
        self.assertNotEqual(result["counts_status"], "exact")
        self.assertTrue(any("session.jsonl:2:" in w for w in result["warnings"]))
