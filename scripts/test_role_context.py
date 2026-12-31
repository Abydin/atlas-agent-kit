"""Deterministic tests for opt-in retrieval, no model, private corpus or network."""
import json
import os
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

    def test_cli_honors_atlas_home_but_explicit_corpus_wins(self):
        env = dict(os.environ, ATLAS_HOME=self.tmp.name)
        script = str(Path(role_context.__file__))
        listing = subprocess.run(
            [sys.executable, script, "list"], env=env,
            text=True, capture_output=True, check=True)
        self.assertEqual(json.loads(listing.stdout), ["reviewer", "writer"])
        self.write("home.md", "## Home note\nOnly this synthetic corpus contains retry.")
        recall = subprocess.run(
            [sys.executable, script, "recall", "reviewer", "retry"], env=env,
            text=True, capture_output=True, check=True)
        self.assertEqual(json.loads(recall.stdout)[0]["source"], "reviewer/skills/home.md")
        explicit = Path(self.tmp.name) / "explicit"
        (explicit / "chosen").mkdir(parents=True)
        (explicit / "chosen" / "AGENT.md").write_text("# Explicit")
        override = subprocess.run(
            [sys.executable, script, "--agents-dir", str(explicit), "list"],
            env=env, text=True, capture_output=True, check=True)
        self.assertEqual(json.loads(override.stdout), ["chosen"])

    def test_cli_expands_current_user_tilde_home(self):
        env = dict(os.environ, HOME=self.tmp.name, ATLAS_HOME="~")
        self.write("tilde.md", "## Retry\nOnly the synthetic home has this note.")
        script = str(Path(role_context.__file__).resolve())
        with tempfile.TemporaryDirectory() as cwd:
            for configured in ("~", "~/"):
                with self.subTest(configured=configured):
                    env["ATLAS_HOME"] = configured
                    listing = subprocess.run([sys.executable, script, "list"], cwd=cwd, env=env,
                                             text=True, capture_output=True, check=True)
                    self.assertEqual(json.loads(listing.stdout), ["reviewer", "writer"])
                    result = subprocess.run([sys.executable, script, "recall", "reviewer", "retry"],
                                            cwd=cwd, env=env, text=True, capture_output=True, check=True)
                    self.assertEqual(json.loads(result.stdout)[0]["source"], "reviewer/skills/tilde.md")
            # A nested current-user tilde path is supported as well.
            nested = Path(self.tmp.name) / "kit" / "agents" / "synthetic"
            nested.mkdir(parents=True)
            (nested / "AGENT.md").write_text("# Synthetic")
            env["ATLAS_HOME"] = "~/kit"
            result = subprocess.run([sys.executable, script, "list"], cwd=cwd, env=env,
                                    text=True, capture_output=True, check=True)
            self.assertEqual(json.loads(result.stdout), ["synthetic"])

    def test_unsupported_env_home_uses_checkout_and_explicit_override_still_wins(self):
        script = str(Path(role_context.__file__).resolve())
        checkout_roles = role_context.list_roles(Path(script).parents[1] / "agents")
        # A tempting relative corpus must never become the environment default.
        with tempfile.TemporaryDirectory() as cwd:
            for unsupported in ("relative", "~synthetic-other-user/kit"):
                root = Path(cwd) / unsupported / "agents" / "unapproved"
                root.mkdir(parents=True)
                (root / "AGENT.md").write_text("# Unapproved")
                env = dict(os.environ, HOME=self.tmp.name, ATLAS_HOME=unsupported)
                listing = subprocess.run([sys.executable, script, "list"], cwd=cwd, env=env,
                                         text=True, capture_output=True, check=True)
                self.assertEqual(json.loads(listing.stdout), checkout_roles)
                override = subprocess.run([sys.executable, script, "--agents-dir", str(self.root), "list"],
                                          cwd=cwd, env=env, text=True, capture_output=True, check=True)
                self.assertEqual(json.loads(override.stdout), ["reviewer", "writer"])

    def test_window_does_not_score_right_clipped_word(self):
        self.write("right.md", "x" * (role_context.MAX_EXCERPT - 6) + " retrying")
        self.assertEqual(role_context.recall(self.root, "reviewer", "retry"), [])

    def test_window_does_not_score_left_clipped_word(self):
        step = role_context.MAX_EXCERPT - 120
        self.write("left.md", "x" * (step - 4) + " preretry")
        self.assertEqual(role_context.recall(self.root, "reviewer", "retry"), [])

    def test_window_still_scores_complete_word(self):
        self.write("valid.md", "x" * (role_context.MAX_EXCERPT - 6) + " retry now")
        result = role_context.recall(self.root, "reviewer", "retry")
        self.assertEqual([r["source"] for r in result], ["reviewer/skills/valid.md"])
        self.assertIn("retry", result[0]["excerpt"])

    def test_fenced_code_comments_do_not_split_sections(self):
        fence = "`" * 3
        shell = ("## Shell\n" + fence + "sh\n# retry\necho stable\n" + fence
                 + "\n## Other\nUnrelated data.\n")
        self.write("shell.md", shell)
        result = role_context.recall(self.root, "reviewer", "retry")
        self.assertEqual(len(result), 1)
        self.assertIn("## Shell", result[0]["excerpt"])
        self.assertIn(fence + "sh", result[0]["excerpt"])
        self.assertIn("# retry\necho stable\n" + fence, result[0]["excerpt"])
        self.assertNotIn("Unrelated", result[0]["excerpt"])

    def test_tilde_and_long_fence_close_only_on_matching_marker(self):
        self.write("fenced.md", "## Steps\n~~~~sh\n~~~\n# retry\n"
                   "```\n~~ test\n~~~~~\n## Other\nUnrelated data.\n")
        result = role_context.recall(self.root, "reviewer", "retry")
        self.assertEqual(len(result), 1)
        self.assertIn("## Steps", result[0]["excerpt"])
        self.assertIn("~~~~~", result[0]["excerpt"])
        self.assertNotIn("Unrelated", result[0]["excerpt"])

    def test_configured_missing_root_fails_instead_of_falling_back(self):
        env = dict(os.environ, ATLAS_HOME=str(Path(self.tmp.name) / "missing"))
        result = subprocess.run(
            [sys.executable, str(Path(role_context.__file__)), "list"],
            env=env, text=True, capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")

    def test_casefolded_whole_words_keep_original_offsets(self):
        self.write("unicode.md", "ß " * 500 + "Straße")
        result = role_context.recall(self.root, "reviewer", "STRASSE")
        self.assertIn("Straße", result[0]["excerpt"])
        self.assertEqual(role_context.recall(self.root, "reviewer", "STRASS"), [])

    def test_cli_output_is_machine_readable(self):
        self.write("learned.md", "### Retry\nRetry with stable ids.")
        result = subprocess.run([sys.executable, str(Path(role_context.__file__)),
                                 "--agents-dir", str(self.root), "recall", "reviewer", "retry"],
                                text=True, capture_output=True, check=True)
        self.assertEqual(json.loads(result.stdout)[0]["source"], "reviewer/skills/learned.md")


if __name__ == "__main__":
    unittest.main()
