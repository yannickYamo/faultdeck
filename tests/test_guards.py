"""Guard the Python capture contract: sampling, private files, status, cost and save failures."""

import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))
from faultdeck import observe, span  # noqa: E402 - test the local checkout


class Guards(unittest.TestCase):
    """Each test records into its own temporary directory."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.file = Path(self.tmp.name) / "nested" / "runs.jsonl"

    def traces(self):
        return [json.loads(line) for line in self.file.read_text().splitlines()]

    def test_sample_rate_is_validated_and_zero_records_nothing(self):
        for bad in (-0.1, 1.5, 2):
            with self.assertRaises(ValueError):
                observe(file=self.file, sample_rate=bad)

        @observe(file=self.file, sample_rate=0)
        def skipped():
            return 7

        @observe(file=self.file, sample_rate=1)
        def kept():
            return 8

        self.assertEqual(skipped(), 7)
        self.assertFalse(self.file.exists())
        self.assertEqual(kept(), 8)
        self.assertEqual(len(self.traces()), 1)

    def test_success_status_cost_rollup_and_duration(self):
        @observe("bill", file=self.file)
        def bill():
            with span("model", cost=0.25):
                time.sleep(0.03)
            with span("tool", cost=0.5):
                pass

        bill()
        (trace,) = self.traces()
        self.assertEqual([s["status"] for s in trace["spans"]], ["ok", "ok", "ok"])
        self.assertEqual(trace["cost"], 0.75)
        self.assertGreaterEqual(trace["ms"], 25)
        self.assertEqual(trace["ms"], trace["spans"][0]["ms"])

    def test_recording_is_private_to_the_owner(self):
        previous = os.umask(0)
        self.addCleanup(os.umask, previous)

        @observe(file=self.file)
        def work():
            return None

        work()
        self.assertEqual(self.file.stat().st_mode & 0o777, 0o600)

    def test_a_failed_save_warns_and_keeps_the_result(self):
        blocker = Path(self.tmp.name) / "blocker"
        blocker.write_text("")

        @observe(file=blocker / "runs.jsonl")
        def work():
            return "done"

        with self.assertWarns(RuntimeWarning):
            self.assertEqual(work(), "done")

    def test_a_non_finite_cost_is_never_written(self):
        @observe(file=self.file)
        def price():
            with span("model", cost=float("nan")):
                pass
            return "done"

        with self.assertWarns(RuntimeWarning):
            self.assertEqual(price(), "done")
        self.assertFalse(self.file.exists() and "NaN" in self.file.read_text())

    def test_a_wrapped_timeout_is_still_a_timeout(self):
        @observe(file=self.file)
        def wrapped():
            with span("pay", operation="o1", write=True):
                try:
                    raise TimeoutError("slow")
                except TimeoutError as exc:
                    raise RuntimeError("wrapped") from exc

        with self.assertRaises(RuntimeError):
            wrapped()
        self.assertEqual(self.traces()[0]["spans"][1]["status"], "timeout")


if __name__ == "__main__":
    unittest.main()
