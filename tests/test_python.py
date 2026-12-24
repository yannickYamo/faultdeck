"""Verify the Python instrumentation and CLI as installed by a local developer."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))
from faultdeck import check, observe, span  # noqa: E402 - test the local checkout


class Capture(unittest.TestCase):
    """Use an isolated workspace and no API keys."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.file = Path(self.tmp.name) / "runs.jsonl"

    def cli(self, *args, code=0):
        result = subprocess.run(
            ["node", str(ROOT / "cli.mjs"), *args],
            capture_output=True,
            text=True,
            cwd=self.tmp.name,
            check=False,
        )
        self.assertEqual(result.returncode, code, result.stderr + result.stdout)
        return result.stdout

    def test_privacy_and_parent(self):
        """Nested spans group the effect without including secrets."""

        @observe("book", file=self.file)
        def book():
            with span("api", request="private"), span("reserve", operation="B", write=True) as s:
                s.update(committed=True, effect="X")
            check("record", True)
            return "private"

        self.assertEqual(book(), "private")
        record = self.file.read_text()
        self.assertNotIn("private", record)
        self.assertEqual(json.loads(record)["spans"][2]["parent"], "2")
        self.assertEqual(
            json.loads(self.cli("diagnose", str(self.file)))["incidents"][0]["code"],
            "no-key",
        )

    def test_timeout(self):
        """A tool exception remains visible to the caller, without logging its text."""

        @observe(file=self.file)
        def fail():
            with span("pay", operation="B", write=True):
                raise TimeoutError("secret")

        self.assertRaises(TimeoutError, fail)
        self.assertNotIn("secret", self.file.read_text())
        self.assertEqual(json.loads(self.file.read_text())["spans"][1]["status"], "timeout")

    def test_dropped_connection_and_typed_labels(self):
        attempts = []

        @observe(workflow="booking", case_id="drop", file=self.file)
        def agent():
            for error in (ConnectionResetError, None):
                try:
                    with span("reserve", write=True, operation="B1", key="B1") as s:
                        attempts.append(error)
                        if error:
                            raise error()
                        s.update(effect=90210, committed="yes", tokens=True)
                        s.update(code="r-2")
                except ConnectionResetError:
                    pass
            try:
                with span("search"):
                    raise ConnectionResetError()
            except ConnectionResetError:
                pass

        agent()
        spans = json.loads(self.file.read_text())["spans"]
        self.assertEqual([s["status"] for s in spans[1:]], ["unknown", "ok", "error"])
        for dropped in ("effect", "committed", "tokens"):
            self.assertNotIn(dropped, spans[2])
        self.assertEqual(spans[2]["code"], "r-2")
        found = json.loads(self.cli("diagnose", str(self.file)))
        codes = [f["code"] for f in found["incidents"]]
        self.assertIn("blind-retry", codes)

    def test_async(self):
        """Exercise async wrapping without requiring a network-capable event loop."""

        @observe(file=self.file)
        async def book():
            check("record", True)
            return 12

        with self.assertRaises(StopIteration) as result:
            book().send(None)
        self.assertEqual(result.exception.value, 12)
        self.assertEqual(json.loads(self.file.read_text())["workflow"], "book")

    def test_ci(self):
        """A full import, incident, regression, correction and reverse regression."""
        self.cli("init")
        self.file.parent.joinpath(".faultdeck/contract.json").write_text(
            (ROOT / "examples/contract.json").read_text()
        )
        self.cli("import", ROOT / "examples/before.jsonl")
        self.cli("import", ROOT / "examples/before.jsonl", code=1)
        for case in ["before", "after"]:
            path = self.cli("regression", "create", case).strip()
            self.assertTrue(json.loads(self.cli("reproduce", path))["matched"])
        self.cli("test", ROOT / "examples/before.jsonl", "--ci", code=1)
        fixed = json.loads(self.cli("test", ROOT / "examples/after.jsonl", "--ci"))
        self.assertEqual([x["delta"] for x in fixed["rows"]], ["fixed", "fixed"])
        self.cli(
            "test",
            ROOT / "examples/before.jsonl",
            ROOT / "examples/after.jsonl",
            code=1,
        )

    def test_request_timeouts(self):
        """Exercise requests-style subclasses without a mandatory HTTP dependency."""
        try:
            from requests.exceptions import ConnectTimeout, ReadTimeout
        except ImportError:
            base = type("Timeout", (Exception,), {"__module__": "requests.exceptions"})
            ConnectTimeout = type("ConnectTimeout", (base,), {})
            ReadTimeout = type("ReadTimeout", (base,), {})

        @observe(file=self.file)
        def dispatch(exception):
            with span("reserve", operation="R", write=True):
                raise exception

        for error in (ConnectTimeout(), ReadTimeout(), ValueError()):
            with self.assertRaises(type(error)):
                dispatch(error)
        statuses = [json.loads(r)["spans"][1]["status"] for r in self.file.read_text().splitlines()]
        self.assertEqual(statuses, ["timeout", "timeout", "error"])

    def test_contract_alone_holds_ci(self):
        """Two identical clean batches must still fail a separate outcome requirement."""
        clean = ROOT / "examples/after.jsonl"
        contract = ROOT / "examples/outcomes.json"
        self.assertTrue(json.loads(self.cli("test", clean, clean))["pass"])
        self.cli("test", clean, clean, "--ci", code=1)
        held = json.loads(self.cli("test", clean, clean, "--contract", contract, "--ci", code=1))
        self.assertFalse(held["pass"])
        self.assertEqual(held["contract"]["violations"][0]["caseId"], "normal")
        self.cli("test", clean, clean, "--contract", code=1)
        self.cli("test", clean, clean, "--contract", ROOT / "examples/contract.json", "--ci")

    def test_repair_cli(self):
        agent = ROOT / "examples/retrying.mjs"
        trial = ROOT / "examples/trial.json"
        contract = ROOT / "examples/outcomes.json"
        report = json.loads(self.cli("repair", agent, trial, contract))
        self.assertTrue(report["verified"])
        self.assertEqual(report["baseline"]["duplicateRuns"], 1)
        self.assertEqual(report["hold"]["contractFailures"], 1)
        self.assertEqual(report["recovery"]["blocked"], 0)
        self.assertEqual(report["recovery"]["tools"], 6)
        self.cli(
            "repair", agent, ROOT / "examples/chaos.json", ROOT / "examples/contract.json", code=1
        )
