#!/usr/bin/env python3
"""Unit tests for the pure/testable logic in the six new enforcement gates
(memory audit 2026-09-03). Covers the parts that don't require live network
or a real session end: command-name extraction, repo-path derivation from
CLAUDE.md, and the PyPI known-cached-endpoint pattern. The gates' end-to-end
firing (stdin JSON in, hookSpecificOutput JSON out) was verified manually
against realistic triggers (see the report handed back to Atlas); these
tests pin the logic so a future edit can't silently break it.

Run: python3 -m pytest $ATLAS_HOME/scripts/hooks/test_new_gates.py -v
     or: python3 -m unittest $ATLAS_HOME/scripts/hooks/test_new_gates.py -v
"""
import importlib.util
import os
import sys
import tempfile
import unittest

HOOKS_DIR = os.path.dirname(os.path.abspath(__file__))


def _load(module_name, filename):
    path = os.path.join(HOOKS_DIR, filename)
    spec = importlib.util.spec_from_file_location(module_name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


cag = _load("command_availability_gate", "command_availability_gate.py")
uwa = _load("uncommitted_work_alert", "uncommitted_work_alert.py")
vpg = _load("verify_published_state_gate", "verify_published_state_gate.py")


class CommandAvailabilityCandidates(unittest.TestCase):
    def test_fires_on_the_actual_incident(self):
        # The real incident: told an agent to use `timeout`, which doesn't
        # exist on stock macOS.
        text = "Run `timeout 30 npm run build` and report."
        self.assertIn("timeout", cag._candidate_commands(text))

    def test_silent_on_prose_mention_no_backticks(self):
        text = "It is time to ship this feature, use git to commit."
        self.assertEqual(cag._candidate_commands(text), set())

    def test_skips_paths_and_env_assignments(self):
        text = "Use `$ATLAS_HOME/scripts/foo.py` and `FOO=bar somecmd` and `/usr/bin/ls`."
        candidates = cag._candidate_commands(text)
        self.assertNotIn("$ATLAS_HOME/scripts/foo.py", candidates)
        self.assertEqual(candidates, set())  # env-assign and absolute paths both skipped

    def test_skips_shell_builtins(self):
        text = "Run `cd /tmp && echo hi`."
        self.assertEqual(cag._candidate_commands(text), set())

    def test_real_available_command_is_a_candidate(self):
        text = "Run `git status` then `ls -la`."
        candidates = cag._candidate_commands(text)
        self.assertEqual(candidates, {"git", "ls"})


class DeriveRepoPaths(unittest.TestCase):
    FAKE_CLAUDE_MD = """
Some preamble.

## Workspace map (local-host)

| Project | Path | Notes |
|---|---|---|
| **Alpha** | `~/Documents/alpha/` | active |
| **Archive** | `~/Documents/Archive/` | dormant |
| **Ideas** (not yet projects) | `~/Documents/Ideas/<name>/` | placeholder |
| **Beta** | `~/Documents/beta/` | active |

## Next section
not a table row here
"""

    def test_parses_derives_and_filters(self):
        with tempfile.NamedTemporaryFile("w", suffix=".md", delete=False) as fh:
            fh.write(self.FAKE_CLAUDE_MD)
            path = fh.name
        try:
            orig = uwa.CLAUDE_MD
            uwa.CLAUDE_MD = path
            try:
                paths = uwa._derive_repo_paths()
            finally:
                uwa.CLAUDE_MD = orig

            home = os.path.expanduser("~")
            self.assertIn(uwa._norm(os.path.join(home, "Documents", "alpha")), paths)
            self.assertIn(uwa._norm(os.path.join(home, "Documents", "beta")), paths)
            # Archive and Ideas rows must never be picked up.
            self.assertNotIn(uwa._norm(os.path.join(home, "Documents", "Archive")), paths)
            joined = " ".join(paths)
            self.assertNotIn("<name>", joined)
            # $ATLAS_HOME (EXTRA_REPOS) is always present regardless of the table.
            self.assertIn(uwa._norm(os.path.join(home, "atlas-agent-kit")), paths)
        finally:
            os.unlink(path)

    def test_trailing_slash_does_not_duplicate(self):
        # Regression pin for the real bug hit during manual verification:
        # EXTRA_REPOS has no trailing slash, a table row can have one, and
        # without normalization that produced $ATLAS_HOME listed twice.
        with tempfile.NamedTemporaryFile("w", suffix=".md", delete=False) as fh:
            fh.write(
                "## Workspace map (local-host)\n\n"
                "| **Atlas** | `$ATLAS_HOME/` | notes |\n\n## Next\n"
            )
            path = fh.name
        try:
            orig = uwa.CLAUDE_MD
            uwa.CLAUDE_MD = path
            try:
                paths = uwa._derive_repo_paths()
            finally:
                uwa.CLAUDE_MD = orig
            home = os.path.expanduser("~")
            kit_path = uwa._norm(os.path.join(home, "atlas-agent-kit"))
            self.assertEqual(paths.count(kit_path), 1)
        finally:
            os.unlink(path)


class PypiAggregatePattern(unittest.TestCase):
    def test_matches_bare_aggregate_json(self):
        self.assertTrue(vpg.PYPI_AGGREGATE_RE.match("https://pypi.org/pypi/requests/json"))
        self.assertTrue(vpg.PYPI_AGGREGATE_RE.match("https://pypi.org/pypi/requests/json/"))

    def test_does_not_match_versioned_endpoint(self):
        self.assertFalse(
            vpg.PYPI_AGGREGATE_RE.match("https://pypi.org/pypi/requests/2.31.0/json")
        )

    def test_does_not_match_authoritative_simple_index(self):
        self.assertFalse(vpg.PYPI_AGGREGATE_RE.match("https://pypi.org/simple/requests/"))

    def test_does_not_match_unrelated_url(self):
        self.assertFalse(vpg.PYPI_AGGREGATE_RE.match("https://example.com/pypi/requests/json"))


if __name__ == "__main__":
    unittest.main()
