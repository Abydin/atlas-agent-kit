#!/usr/bin/env python3
"""
Tests for scripts/ledger_append.py - t-295 (t-134 Phase B).

Covers the new report-writing mode: arg parsing, report-first-then-ledger
ordering, the goal-linked requirement (--title implies --category and --goal
are required), --points repeatable/comma-splitting, body/bodyPath mutual
exclusion, auto-spill of an oversized inline body, and backward compatibility
(no report args -> ledger-only, unchanged behavior).

Each test runs the real script as a subprocess with ATLAS_HOME pointed at an
isolated temp dir, so nothing here ever touches the live logs/ or data/.

Run: python3 $ATLAS_HOME/scripts/test_ledger_append.py -v
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPT = os.path.join(REPO, "scripts", "ledger_append.py")


class LedgerAppendTestBase(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="ledger_append_test_")
        self.env = dict(os.environ, ATLAS_HOME=self.home)
        self.ledger_path = os.path.join(self.home, "logs", "dispatch_ledger.jsonl")
        self.reports_path = os.path.join(self.home, "data", "reports.jsonl")

    def tearDown(self):
        shutil.rmtree(self.home, ignore_errors=True)

    def run_script(self, *args):
        return subprocess.run(
            [sys.executable, SCRIPT, *args],
            env=self.env,
            capture_output=True,
            text=True,
        )

    def read_jsonl(self, path):
        if not os.path.exists(path):
            return []
        with open(path) as fh:
            return [json.loads(line) for line in fh if line.strip()]


class LedgerOnlyBackwardCompat(LedgerAppendTestBase):
    """No report args given -> behaves exactly as before t-295."""

    def test_ledger_only_close_unchanged(self):
        result = self.run_script(
            "--task", "t-1", "--status", "done", "--summary", "shipped it", "--agent", "hephaestus",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        ledger = self.read_jsonl(self.ledger_path)
        self.assertEqual(len(ledger), 1)
        self.assertEqual(ledger[0]["taskId"], "t-1")
        self.assertEqual(ledger[0]["status"], "done")
        self.assertEqual(ledger[0]["summary"], "shipped it")
        # no report written when --title is absent
        self.assertEqual(self.read_jsonl(self.reports_path), [])

    def test_bad_status_still_rejected(self):
        result = self.run_script("--task", "t-1", "--status", "sideways")
        self.assertEqual(result.returncode, 2)
        self.assertEqual(self.read_jsonl(self.ledger_path), [])


class GoalLinkedReportRequirements(LedgerAppendTestBase):
    """--title switches on report-writing mode; --category and --goal become required."""

    def test_title_without_category_rejected(self):
        result = self.run_script(
            "--task", "t-1", "--status", "done", "--title", "Shipped X", "--goal", "Ship X",
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn("category", result.stderr)
        self.assertEqual(self.read_jsonl(self.reports_path), [])
        self.assertEqual(self.read_jsonl(self.ledger_path), [])

    def test_title_without_goal_rejected(self):
        result = self.run_script(
            "--task", "t-1", "--status", "done", "--title", "Shipped X", "--category", "build",
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn("goal", result.stderr)
        self.assertEqual(self.read_jsonl(self.reports_path), [])
        self.assertEqual(self.read_jsonl(self.ledger_path), [])

    def test_invalid_category_rejected(self):
        result = self.run_script(
            "--task", "t-1", "--status", "done",
            "--title", "Shipped X", "--category", "nonsense", "--goal", "Ship X",
        )
        self.assertEqual(result.returncode, 2)
        self.assertEqual(self.read_jsonl(self.reports_path), [])


class ReportThenLedgerOrdering(LedgerAppendTestBase):
    def test_report_written_first_then_ledger_shares_dispatch_id(self):
        result = self.run_script(
            "--task", "t-127", "--status", "done", "--summary", "shipped X; build green",
            "--agent", "hephaestus",
            "--title", "Shipped the X endpoint",
            "--category", "build",
            "--goal", "Ship the X endpoint with tests",
            "--points", "Added route", "--points", "Added tests, 12 passing",
        )
        self.assertEqual(result.returncode, 0, result.stderr)

        reports = self.read_jsonl(self.reports_path)
        ledger = self.read_jsonl(self.ledger_path)
        self.assertEqual(len(reports), 1)
        self.assertEqual(len(ledger), 1)

        rep = reports[0]
        led = ledger[0]
        self.assertEqual(rep["taskId"], "t-127")
        self.assertEqual(rep["dispatchId"], led["dispatchId"])  # same dispatch, linked
        self.assertEqual(rep["agent"], "hephaestus")
        self.assertEqual(rep["title"], "Shipped the X endpoint")
        self.assertEqual(rep["category"], "build")
        self.assertEqual(rep["kind"], "markdown")
        self.assertEqual(rep["status"], "done")
        self.assertEqual(rep["goal"], "Ship the X endpoint with tests")
        self.assertEqual(rep["excerpt"], "shipped X; build green")
        # "--points" repeatable AND comma-splitting within one value
        self.assertEqual(rep["points"], ["Added route", "Added tests", "12 passing"])

        # stdout prints report line first, then ledger line (ordering visible on the wire too)
        stdout_lines = [ln for ln in result.stdout.strip().split("\n") if ln]
        self.assertEqual(len(stdout_lines), 2)
        self.assertEqual(json.loads(stdout_lines[0])["id"], rep["id"])
        self.assertEqual(json.loads(stdout_lines[1])["dispatchId"], led["dispatchId"])

    def test_excerpt_override_does_not_fall_back_to_summary(self):
        result = self.run_script(
            "--task", "t-1", "--status", "done", "--summary", "short ledger summary",
            "--title", "T", "--category", "build", "--goal", "G",
            "--excerpt", "a richer excerpt for the report card",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        rep = self.read_jsonl(self.reports_path)[0]
        self.assertEqual(rep["excerpt"], "a richer excerpt for the report card")


class BodyHandling(LedgerAppendTestBase):
    def test_body_and_body_file_mutually_exclusive(self):
        result = self.run_script(
            "--task", "t-1", "--status", "done",
            "--title", "T", "--category", "build", "--goal", "G",
            "--body", "inline", "--body-file", "docs/x.md",
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn("mutually exclusive", result.stderr)
        self.assertEqual(self.read_jsonl(self.reports_path), [])

    def test_body_file_sets_bodyPath_verbatim(self):
        result = self.run_script(
            "--task", "t-1", "--status", "done",
            "--title", "T", "--category", "design", "--goal", "G",
            "--body-file", "docs/agent-lifecycle-report-design.md",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        rep = self.read_jsonl(self.reports_path)[0]
        self.assertEqual(rep["bodyPath"], "docs/agent-lifecycle-report-design.md")
        self.assertNotIn("body", rep)

    def test_small_body_stays_inline(self):
        result = self.run_script(
            "--task", "t-1", "--status", "done",
            "--title", "T", "--category", "build", "--goal", "G",
            "--body", "a short writeup",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        rep = self.read_jsonl(self.reports_path)[0]
        self.assertEqual(rep["body"], "a short writeup")
        self.assertNotIn("bodyPath", rep)

    def test_oversized_inline_body_auto_spills_to_bodyPath(self):
        big = "x" * 5000  # over the 4096-byte cap
        result = self.run_script(
            "--task", "t-1", "--status", "done",
            "--title", "T", "--category", "build", "--goal", "G",
            "--body", big,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("spilled", result.stderr)
        rep = self.read_jsonl(self.reports_path)[0]
        self.assertNotIn("body", rep)
        self.assertIn("bodyPath", rep)
        spilled_path = os.path.join(self.home, rep["bodyPath"])
        self.assertTrue(os.path.exists(spilled_path))
        with open(spilled_path) as fh:
            self.assertEqual(fh.read(), big)


if __name__ == "__main__":
    unittest.main(verbosity=2)
