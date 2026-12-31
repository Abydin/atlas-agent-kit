"""Deterministic tests for opt-in retrieval, no model, private corpus or network."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import role_context


class RoleContextTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / "agents"
        for role in ("reviewer", "writer"):
            directory = self.root / role / "skills"
            directory.mkdir(parents=True)
            (directory.parent / "AGENT.md").write_text("# Example role\n", encoding="utf-8")
        self.skill = self.root / "reviewer" / "skills"

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, name, body):
        (self.skill / name).write_text(body, encoding="utf-8")

    def test_list_only_valid_role_directories(self):
        (self.root / "unrelated").mkdir()
        (self.root / "outside").symlink_to(self.root / "reviewer", target_is_directory=True)
        self.assertEqual(role_context.list_roles(self.root), ["reviewer", "writer"])

    def test_selects_only_current_role_and_returns_empty_on_no_match(self):
        self.write("learned.md", "# Review\n\n### Validate tests\nCheck the queue before release.\n\n### Other\nTypography rules.\n")
        (self.root / "writer" / "skills" / "learned.md").write_text("Queue shared private note", encoding="utf-8")
        result = role_context.recall(self.root, "reviewer", "queue")
        self.assertEqual(len(result), 1)
        self.assertIn("Check the queue", result[0]["excerpt"])
        self.assertNotIn("Typography", result[0]["excerpt"])
        self.assertEqual(role_context.recall(self.root, "reviewer", "unmatched"), [])

    def test_bounds_results_and_is_deterministic(self):
        for i in range(5):
            self.write(f"lesson-{i}.md", "### Queue safety\nQueue " + "word " * 1500)
        result = role_context.recall(self.root, "reviewer", "queue safety")
        self.assertEqual(result, role_context.recall(self.root, "reviewer", "queue safety"))
        self.assertLessEqual(len(result), 3)
        self.assertLessEqual(sum(len(x["excerpt"]) for x in result), 3500)
        self.assertLessEqual(len(json.dumps(result, ensure_ascii=False)), 5000)

    def test_rejects_unsafe_role_and_ignores_symlink_and_oversize_source(self):
        outside = Path(self.tmp.name) / "another.md"
        outside.write_text("outside-authentication", encoding="utf-8")
        (self.skill / "link.md").symlink_to(outside)
        self.write("oversized.md", "oversized-authentication " + "x" * (role_context.MAX_FILE_BYTES + 1))
        self.assertEqual(role_context.recall(self.root, "reviewer", "authentication"), [])
        for unsafe in ("../reviewer", "/writer", "Reviewer", "missing"):
            with self.assertRaises(ValueError):
                role_context.recall(self.root, unsafe, "review")

    def test_cli_output_is_machine_readable(self):
        self.write("learned.md", "### Retry\nRetry with stable ids.")
        result = subprocess.run([sys.executable, str(Path(role_context.__file__)),
                                 "--agents-dir", str(self.root), "recall", "reviewer", "retry"],
                                text=True, capture_output=True, check=True)
        self.assertEqual(json.loads(result.stdout)[0]["source"], "reviewer/skills/learned.md")


if __name__ == "__main__":
    unittest.main()
