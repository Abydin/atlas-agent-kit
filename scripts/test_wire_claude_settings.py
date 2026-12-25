import contextlib
import io
import json
import os
import stat
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import wire_claude_settings as w  # noqa: E402

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def run(*argv):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        rc = w.main(list(argv))
    return rc, out.getvalue()


class WireTests(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        self.s = os.path.join(self.td.name, ".claude", "settings.json")

    def tearDown(self):
        self.td.cleanup()

    def wire(self, apply=True):
        args = ["wire", "--settings", self.s, "--repo", REPO]
        return run(*args, *(["--apply"] if apply else []))

    def load(self):
        return json.load(open(self.s))

    def test_dry_run_writes_nothing(self):
        rc, out = self.wire(apply=False)
        self.assertEqual(rc, 0)
        self.assertIn("dry run", out)
        self.assertFalse(os.path.exists(self.s))
        self.assertFalse(os.path.exists(os.path.dirname(self.s)))

    def test_wire_creates_file_mode_0600_with_real_paths(self):
        self.wire()
        data = self.load()
        cmds = [h["command"] for g in data["hooks"]["PreToolUse"] for h in g["hooks"]]
        self.assertTrue(all(w.PLACEHOLDER not in c for c in cmds))
        self.assertTrue(any(os.path.join(REPO, "scripts/hooks/git_push_gate.py") in c for c in cmds))
        # every command is guarded so a moved or deleted repo allows instead of blocking
        self.assertTrue(all(c.startswith("[ -f ") and c.endswith(" || exit 0") for c in cmds))
        self.assertEqual(stat.S_IMODE(os.stat(self.s).st_mode), 0o600)

    def test_merge_keeps_existing_and_backs_up_once(self):
        os.makedirs(os.path.dirname(self.s))
        orig = {"model": "x", "permissions": {"allow": ["Read"]},
                "hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "echo mine"}]}]}}
        open(self.s, "w").write(json.dumps(orig))
        self.wire()
        data = self.load()
        self.assertEqual(data["model"], "x")
        self.assertEqual(data["permissions"], {"allow": ["Read"]})
        bash = [g for g in data["hooks"]["PreToolUse"] if g["matcher"] == "Bash"]
        self.assertEqual(len(bash), 1)
        self.assertEqual(bash[0]["hooks"][0]["command"], "echo mine")
        self.assertEqual(json.load(open(self.s + w.SUFFIX_BAK)), orig)
        # second run is a no-op and keeps the ORIGINAL backup
        rc, out = self.wire()
        self.assertIn("already wired", out)
        self.assertEqual(json.load(open(self.s + w.SUFFIX_BAK)), orig)

    def test_round_trip_restores_exact_bytes(self):
        os.makedirs(os.path.dirname(self.s))
        original = b'{\n  "model":   "x"\n}\n'
        open(self.s, "wb").write(original)
        self.wire()
        self.assertNotEqual(open(self.s, "rb").read(), original)
        rc, out = run("unwire", "--settings", self.s, "--apply")
        self.assertEqual(open(self.s, "rb").read(), original)
        self.assertFalse(os.path.exists(self.s + w.SUFFIX_MANIFEST))

    def test_round_trip_removes_file_we_created(self):
        self.wire()
        run("unwire", "--settings", self.s, "--apply")
        self.assertFalse(os.path.exists(self.s))

    def test_unwire_after_user_edit_keeps_the_edit(self):
        self.wire()
        data = self.load()
        data["theme"] = "dark"
        open(self.s, "w").write(json.dumps(data))
        rc, out = run("unwire", "--settings", self.s, "--apply")
        after = self.load()
        self.assertEqual(after, {"theme": "dark"})

    def test_unwire_dry_run_changes_nothing(self):
        self.wire()
        before = open(self.s, "rb").read()
        run("unwire", "--settings", self.s)
        self.assertEqual(open(self.s, "rb").read(), before)

    def test_unwire_without_manifest_is_noop(self):
        rc, out = run("unwire", "--settings", self.s, "--apply")
        self.assertEqual(rc, 0)
        self.assertIn("nothing to undo", out)

    def test_refuses_invalid_json_and_symlink(self):
        os.makedirs(os.path.dirname(self.s))
        open(self.s, "w").write("{not json")
        with self.assertRaises(SystemExit):
            self.wire()
        os.unlink(self.s)
        real = os.path.join(self.td.name, "real.json")
        open(real, "w").write("{}")
        os.symlink(real, self.s)
        with self.assertRaises(SystemExit):
            self.wire()

    def make_repo(self, name):
        import shutil
        repo = os.path.join(self.td.name, name)
        os.makedirs(os.path.join(repo, "config"))
        shutil.copy(os.path.join(REPO, "config", "claude-hooks.example.json"), os.path.join(repo, "config"))
        return repo

    def test_path_with_space_and_single_quote_round_trips(self):
        import shlex
        repo = self.make_repo("it's my repo")
        run("wire", "--settings", self.s, "--repo", repo, "--apply")
        cmds = [h["command"] for g in self.load()["hooks"]["PreToolUse"] for h in g["hooks"]]
        script = os.path.join(repo, "scripts", "hooks", "git_push_gate.py")
        self.assertTrue(any(shlex.quote(script) in c for c in cmds))
        for c in cmds:
            parts = shlex.split(c)  # must parse cleanly
            self.assertEqual(parts[:2], ["[", "-f"])
            self.assertEqual(parts[-3:], ["||", "exit", "0"])
        # unwire removes exactly those entries, even though the path has a quote
        data = self.load()
        data["theme"] = "dark"
        open(self.s, "w").write(json.dumps(data))
        run("unwire", "--settings", self.s, "--apply")
        self.assertEqual(self.load(), {"theme": "dark"})

    def test_unwire_does_not_need_the_repo(self):
        import shutil
        repo = self.make_repo("gone")
        run("wire", "--settings", self.s, "--repo", repo, "--apply")
        data = self.load()
        data["theme"] = "dark"
        open(self.s, "w").write(json.dumps(data))
        shutil.rmtree(repo)
        run("unwire", "--settings", self.s, "--apply")
        self.assertEqual(self.load(), {"theme": "dark"})

    def test_nothing_to_remove_keeps_manifest_and_backup(self):
        os.makedirs(os.path.dirname(self.s))
        open(self.s, "w").write('{"a": 1}')
        self.wire()
        open(self.s, "w").write('{"a": 2}')  # user replaced the file, our entries gone
        rc, out = run("unwire", "--settings", self.s, "--apply")
        self.assertIn("nothing to remove", out)
        self.assertTrue(os.path.exists(self.s + w.SUFFIX_MANIFEST))
        self.assertTrue(os.path.exists(self.s + w.SUFFIX_BAK))

    def test_guard_makes_a_missing_script_exit_zero(self):
        import subprocess
        repo = self.make_repo("tmp repo")
        run("wire", "--settings", self.s, "--repo", repo, "--apply")
        cmd = self.load()["hooks"]["PreToolUse"][0]["hooks"][0]["command"]
        r = subprocess.run(["sh", "-c", cmd], capture_output=True)
        self.assertEqual(r.returncode, 0)

if __name__ == "__main__":
    unittest.main()
