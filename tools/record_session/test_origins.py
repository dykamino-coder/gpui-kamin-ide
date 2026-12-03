"""Explicit producer origins govern series; legacy uncertainty preserves output."""

from test_regressions import RegressionTests


class OriginTests(RegressionTests):
    def test_three_origin_counts_are_disjoint_and_exhaustive(self):
        self.write([
            {"kind": "action", "t": 1, "action": "anything", "dispatch_id": "1000000",
             "origin": {"kind": "dispatch", "id": "1000000"}},
            {"kind": "action", "t": 2, "action": "anything",
             "origin": {"kind": "autonomous", "source": "timer", "at_ns": "2000000"}},
            {"kind": "action", "t": 3, "action": "anything"}], format_version=3)
        summary = self.summary()
        counts = [summary[k] for k in (
            "actions_in_dispatch", "actions_without_dispatch", "actions_unknown_origin")]
        self.assertEqual(counts, [1, 1, 1])
        self.assertEqual(sum(counts), len(summary["actions"]))

    def test_action_origins_partition_the_summary(self):
        from record_session.report import summarize
        from record_session.read import read_session
        for unknown_count in (3, 3, 2):
            with self.subTest(unknown_count=unknown_count):
                self.write([
                    {"kind": "action", "t": 0, "action": "anything", "dispatch_id": "0"},
                    *({"kind": "action", "t": i + 1, "action": "anything", "input": None}
                      for i in range(unknown_count))])
                summary = self.summary()
                self.assertEqual(summary["actions_without_dispatch"], 0)
                self.assertEqual(summary["actions_unknown_origin"], unknown_count)
                self.assertEqual(summary["actions_in_dispatch"], 1)
                self.assertEqual(sum(summary[k] for k in (
                    "actions_in_dispatch", "actions_without_dispatch", "actions_unknown_origin")),
                    len(summary["actions"]))
                self.assertIn(f"unknown origin={unknown_count}", summarize(read_session(self.path)))

    def test_autonomous_timestamp_is_required_and_must_be_integer_text(self):
        for timestamp in (None, "--1", "bad", "", 1, 1.5, True):
            with self.subTest(timestamp=timestamp):
                origin = {"kind": "autonomous", "source": "timer"}
                if timestamp is not None:
                    origin["at_ns"] = timestamp
                self.write([{"kind": "action", "t": 1, "action": "anything",
                             "origin": origin}], format_version=3)
                summary = self.summary()
                self.assertNotEqual(summary["counts_status"], "exact")
                self.assertEqual(len(summary["actions"]), 1)
                self.assertEqual(summary["actions_unknown_origin"], 1)
                self.assertTrue(any("session.jsonl:2:" in w for w in summary["warnings"]))

    def test_valid_autonomous_timestamp_preserves_submicrosecond_boundary(self):
        self.write([
            {"kind": "action", "t": 1, "action": "anything", "dispatch_id": "1000000",
             "origin": {"kind": "dispatch", "id": "1000000"}},
            {"kind": "action", "t": 1, "action": "anything",
             "origin": {"kind": "autonomous", "source": "timer", "at_ns": "1000400"}},
            {"kind": "frame", "t": 2, "draw_start_id": "1000200"}], format_version=3)
        summary = self.summary()
        self.assertEqual(summary["counts_status"], "exact")
        self.assertEqual([a["series_frames"] for a in summary["actions"]], [1, 0])
        self.assertEqual(summary["actions_without_dispatch"], 1)
        self.assertEqual(summary["actions_unknown_origin"], 0)

    def test_autonomous_reload_keeps_summary_and_bounds_previous_dispatch(self):
        self.write([
            {"kind": "action", "t": 10, "action": "release", "dispatch_id": "10000000",
             "origin": {"kind": "dispatch", "id": "10000000"}},
            {"kind": "action", "t": 11, "action": "open", "dispatch_id": None,
             "origin": {"kind": "autonomous", "source": "file_watcher", "at_ns": "11000000"}},
            {"kind": "frame", "t": 30, "draw_start_t": 14}], format_version=3)
        summary = self.summary()
        self.assertEqual(summary["counts_status"], "exact")
        self.assertEqual([a["series_frames"] for a in summary["actions"]], [0, 1])

    def test_preset_resize_shares_release_series_without_name_inference(self):
        for name in ("resize", "unknown"):
            with self.subTest(name=name):
                self.write([
                    {"kind": "action", "t": t, "action": action, "dispatch_id": "10000000",
                     "origin": {"kind": "dispatch", "id": "10000000"}}
                    for t, action in ((10, "release"), (11, name))] + [
                    {"kind": "frame", "t": 30, "draw_start_t": 14}], format_version=3)
                summary = self.summary()
                self.assertEqual(summary["dispatches"], 1)
                self.assertEqual(summary["actions_without_dispatch"], 0)
                self.assertEqual([a["series_frames"] for a in summary["actions"]], [1, 1])

    def test_legacy_unknown_origin_preserves_other_action_series(self):
        for name in ("open", "resize", "key", "anything"):
            with self.subTest(name=name):
                self.write([
                    {"kind": "action", "t": 1, "action": "key", "dispatch_id": "1000000"},
                    {"kind": "action", "t": 2, "action": name, "input": None},
                    {"kind": "frame", "t": 3},
                    {"kind": "action", "t": 4, "action": "key", "dispatch_id": "4000000"}])
                summary = self.summary()
                self.assertEqual(len(summary["actions"]), 3)
                self.assertNotEqual(summary["counts_status"], "exact")
                self.assertTrue(any("session.jsonl:3:" in w for w in summary["warnings"]))
                self.assertIsNone(summary["actions"][1]["series_frames"])
                self.assertEqual(summary["actions"][0]["series_until_ns"], "4000000")


if __name__ == "__main__":
    import unittest
    unittest.main()
