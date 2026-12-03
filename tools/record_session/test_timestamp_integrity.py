"""Exact autonomous times must agree with the producer's rounded row time."""

import random
from decimal import Decimal
from record_session.identity import exact_time

from test_regressions import RegressionTests


class TimestampIntegrityTests(RegressionTests):
    def test_millisecond_display_precision_cannot_reject_nanosecond_authority(self):
        for offset in range(-100, 101):
            micros = (2**43) * 1000 + offset
            for sign in (-1, 1):
                with self.subTest(offset=offset, sign=sign):
                    display = Decimal(str(sign * micros / 1000))
                    self.assertTrue(exact_time(str(sign * micros * 1000), display))

    def test_integer_conversion_and_division_display_rounding(self):
        for boundary in (2**53, (2**43) * 1000, (2**63) // 1000, (2**64 - 1) // 1000):
            for offset in range(-100, 101):
                micros = boundary + offset
                if micros * 1000 > 2**64 - 1:
                    continue
                for sign in (-1, 1):
                    # This models the two binary steps used only for display.
                    display = Decimal(str(sign * float(micros) / 1000))
                    self.assertTrue(exact_time(str(sign * micros * 1000), display),
                                    (micros, sign, display))

    def test_exact_time_uses_producer_grid_and_half_away_from_zero(self):
        for t, ns in [(1.0004, "1000400"), (0, "500"), (1, "1000500"),
                      (-1, "-1000500"), (-0.0004, "-400")]:
            with self.subTest(t=t, ns=ns):
                self.assertFalse(exact_time(ns, t))
        for t, ns in [(0.001, "500"), (-0.001, "-500"),
                      (1, "999500"), (-1, "-999500"), (0, "-499")]:
            with self.subTest(t=t, ns=ns):
                self.assertTrue(exact_time(ns, t))

    def record(self, timestamp):
        origin = {"kind": "autonomous", "source": "timer"}
        if timestamp is not None:
            origin["at_ns"] = timestamp
        self.write([
            {"kind": "action", "t": 1, "dispatch_id": "1000100",
             "origin": {"kind": "dispatch", "id": "1000100"}},
            {"kind": "action", "t": 1, "origin": origin},
            {"kind": "frame", "t": 2, "draw_start_id": "1000450"},
        ], format_version=3)

    def test_corrupt_exact_times_preserve_summary_and_never_claim_exact(self):
        rng = random.Random(1381)
        corrupt = [None, "-1000400", "+1000400", "9000400", "9" * 400,
                   "9" * 5000, "0" * 5000 + "1000400", "18446744073709551616"]
        corrupt += [str(1000400 + rng.randint(1, 100000) * 1000) for _ in range(40)]
        for timestamp in corrupt:
            with self.subTest(timestamp=str(timestamp)[:30]):
                self.record(timestamp)
                summary = self.summary()
                self.assertNotEqual(summary["counts_status"], "exact")
                self.assertEqual(len(summary["actions"]), 2)
                self.assertEqual(summary["actions_unknown_origin"], 1)
                self.assertTrue(any("session.jsonl:3:" in w for w in summary["warnings"]))

    def test_lost_exact_time_covers_the_whole_rounding_interval(self):
        self.record(None)
        summary = self.summary()
        self.assertEqual(summary["actions"][0]["series_status"], "uncertain_evidence_gap")
        self.assertIsNone(summary["actions"][0]["series_frames"])
        gap = summary["evidence_gaps"][0]
        self.assertEqual(int(gap["from_ns"]), 999500)
        self.assertEqual(int(gap["until_ns"]), 1000500)

    def test_oversized_unquoted_integer_keeps_the_summary(self):
        for digits in (400, 5000, 20000):
            self.record("9" * digits)
            raw = self.path.read_bytes().replace(('"' + '9' * digits + '"').encode(), ('9' * digits).encode())
            self.path.write_bytes(raw)
            summary = self.summary()
            self.assertNotEqual(summary["counts_status"], "exact")
            self.assertEqual(summary["actions_unknown_origin"], 1)
            self.assertEqual(len(summary["actions"]), 2)
            self.assertTrue(any("session.jsonl:3:" in w for w in summary["warnings"]))

    def test_valid_times_inside_rounding_bin_remain_exact(self):
        for timestamp in ("999501", "1000000", "1000400", "1000499"):
            with self.subTest(timestamp=timestamp):
                self.record(timestamp)
                self.assertEqual(self.summary()["counts_status"], "exact")
