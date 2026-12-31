"""Synthetic shared memory-config contract; no real memory or model access."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
NODE = shutil.which("node")
NODE_STRIP_TYPES = False
if NODE:
    version = subprocess.run([NODE, "--version"], capture_output=True, text=True, check=True).stdout.strip()
    major, minor = (int(v) for v in version.lstrip("v").split(".")[:2])
    NODE_STRIP_TYPES = major > 22 or (major == 22 and minor >= 6)


class MemoryConfigTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        self.atlas = self.home / "kit"
        self.config = self.home / "config.json"
        self.env = dict(os.environ, HOME=str(self.home), ATLAS_HOME=str(self.atlas),
                        ATLAS_MEMORY_CONFIG=str(self.config), PYTHONDONTWRITEBYTECODE="1", PYTHONPATH="")
        self.env.pop("NODE_OPTIONS", None)
        self.env.pop("DISTILL_MEMORY_ROOT", None)
        self.defaults = {
            "home": str(self.atlas / "memory" / "home"),
            "kit": str(self.atlas / "memory" / "kit"),
        }

    def tearDown(self):
        self.tmp.cleanup()

    def config_results(self, value):
        self.config.write_text(json.dumps(value))
        return self._python_config()

    def _python_config(self, cwd=None):
        script_dir = str(REPO / "scripts")
        result = subprocess.run(
            [sys.executable, "-c",
             f"import sys; sys.path.insert(0, {script_dir!r}); import json, memory_config; print(json.dumps(memory_config.load_config()))"],
            cwd=cwd or REPO / "scripts", env=self.env, capture_output=True, text=True, check=True)
        return json.loads(result.stdout)

    def _node_json(self, query, cwd=None):
        uri = (REPO / "cockpit/lib/memoryRoots.ts").as_uri()
        script = f'import {{DEFAULT_MEMORY_FOLDERS, isUnderKnownMemoryRoot}} from {json.dumps(uri)}; console.log(JSON.stringify({query}));'
        result = subprocess.run(
            [NODE, "--experimental-strip-types", "--input-type=module", "-e", script],
            cwd=cwd or REPO / "cockpit", env=self.env, capture_output=True, text=True, check=True)
        return json.loads(result.stdout)

    def _node_folders(self, cwd=None):
        return self._node_json("DEFAULT_MEMORY_FOLDERS", cwd)

    def test_nonobject_and_invalid_folder_shapes_fall_back(self):
        for value in (None, [], "bad", 123, {"folders": ["bad"]},
                      {"folders": {"home": 0}}, {"folders": {"home": ""}},
                      {"folders": {"kit": "/synthetic/kit"}},
                      {"folders": {"home": "/synthetic/home", "kit": None}}):
            with self.subTest(value=value):
                self.assertEqual(self.config_results(value)["folders"], self.defaults)

    def test_custom_roots_only_reference_known_folder_keys(self):
        valid = {"folders": {"home": "/synthetic/home", "project": "/synthetic/project"},
                 "project_roots": {"/synthetic/project-code": "project"}}
        self.assertEqual(self.config_results(valid), valid)
        no_roots = self.config_results({"folders": valid["folders"]})
        self.assertEqual(no_roots, {"folders": valid["folders"], "project_roots": {}})
        for malformed in (
            {"folders": valid["folders"], "project_roots": []},
            {"folders": valid["folders"], "project_roots": {"/synthetic/code": "missing"}},
            {"folders": valid["folders"], "project_roots": {"/synthetic/code": ["project"]}},
        ):
            with self.subTest(malformed=malformed):
                self.assertEqual(self.config_results(malformed)["folders"], self.defaults)

    def test_invalid_json_constants_and_truncated_json_fall_back(self):
        for raw in ('{"folders": {"home": "/synthetic/home"}, "ignored": NaN}', "{"):
            with self.subTest(raw=raw):
                self.config.write_text(raw)
                self.assertEqual(self._python_config()["folders"], self.defaults)

    @unittest.skipUnless(NODE_STRIP_TYPES, "Node >=22.6 needed to import TS directly")
    def test_cockpit_and_python_use_same_accepted_and_rejected_folders(self):
        for value in (
            {}, None, [], {"folders": ["bad"]}, {"folders": {"home": 0}},
            {"folders": {"kit": "/synthetic/kit"}},
            {"folders": {"home": "/synthetic/home", "project": "/synthetic/project"}},
            {"folders": {"home": "/synthetic/home"}, "project_roots": {"/synthetic/x": "missing"}},
            {"folders": {"home": "/synthetic/home"}, "project_roots": {"/synthetic/x": "home"}},
        ):
            with self.subTest(value=value):
                python = self.config_results(value)["folders"]
                self.assertEqual(self._node_folders(), python)


    def test_nonportable_strings_and_invalid_utf8_fall_back(self):
        for value in ("\u0085", "\ufeff", "\u001c", "\x00", "/path\x00bad", "\ud800", "\udfff"):
            for config in (
                {"folders": {"home": value}},
                {"folders": {"home": "/synthetic/home", value: "/synthetic/project"}},
                {"folders": {"home": "/synthetic/home"}, "project_roots": {value: "home"}},
            ):
                with self.subTest(config=repr(config)):
                    self.assertEqual(self.config_results(config)["folders"], self.defaults)
                    if NODE_STRIP_TYPES:
                        self.assertEqual(self._node_folders(), self.defaults)
        for raw in (b'{"folders":{"home":"/synthetic/\xff"}}',
                    b'\xef\xbb\xbf{"folders":{"home":"/synthetic/home"}}'):
            with self.subTest(raw=raw):
                self.config.write_bytes(raw)
                self.assertEqual(self._python_config()["folders"], self.defaults)
                if NODE_STRIP_TYPES:
                    self.assertEqual(self._node_folders(), self.defaults)

    def test_unicode_and_duplicate_keys_preserve_real_runtime_semantics(self):
        folders = {"home": "~/memory with spaces/\U0001f680", "proje\u0301ct": "/synthetic/日本語"}
        self.assertEqual(self.config_results({"folders": folders})["folders"], folders)
        if NODE_STRIP_TYPES:
            self.assertEqual(self._node_folders(), folders)
        # Both JSON parsers use the final duplicate member, not a prototype.
        self.config.write_text('{"folders":{"home":"/ignored","home":"/kept","__proto__":"/synthetic/proto"},"project_roots":{"/code":"__proto__"}}')
        expected = {"home": "/kept", "__proto__": "/synthetic/proto"}
        self.assertEqual(self._python_config()["folders"], expected)
        if NODE_STRIP_TYPES:
            self.assertEqual(self._node_folders(), expected)

    def test_relative_and_named_user_paths_fall_back_independent_of_cwd(self):
        python_cwd = self.home / "python-cwd"
        node_cwd = self.home / "node-cwd"
        python_cwd.mkdir()
        node_cwd.mkdir()
        for value in ("memory", "../memory", "~nonexistent-user", "~nonexistent-user/memory"):
            for config in (
                {"folders": {"home": value}},
                {"folders": {"home": "/synthetic/home"}, "project_roots": {value: "home"}},
            ):
                with self.subTest(config=config):
                    self.config.write_text(json.dumps(config))
                    self.assertEqual(self._python_config(python_cwd)["folders"], self.defaults)
                    if NODE_STRIP_TYPES:
                        self.assertEqual(self._node_folders(node_cwd), self.defaults)

    def test_env_config_paths_use_absolute_or_current_tilde(self):
        python_cwd = self.home / "python-cwd"
        node_cwd = self.home / "node-cwd"
        python_cwd.mkdir()
        node_cwd.mkdir()
        for folder in (python_cwd, node_cwd):
            (folder / "local.json").write_text(json.dumps({"folders": {"home": "/unexpected/home"}}))
        for config_path in ("local.json", "~nonexistent-user/config.json"):
            with self.subTest(config_path=config_path):
                self.env["ATLAS_MEMORY_CONFIG"] = config_path
                self.assertEqual(self._python_config(python_cwd)["folders"], self.defaults)
                if NODE_STRIP_TYPES:
                    self.assertEqual(self._node_folders(node_cwd), self.defaults)

        # Config file itself may be reached through a directory symlink and .. .
        branch = self.home / "branch"
        nested = branch / "nested"
        nested.mkdir(parents=True)
        (self.home / "link").symlink_to(nested)
        (self.home / "settings.json").write_text(json.dumps({"folders": {"home": "/lexical/home"}}))
        (branch / "settings.json").write_text(json.dumps({"folders": {"home": "/actual/home"}}))
        self.env["ATLAS_MEMORY_CONFIG"] = "~/link/../settings.json"
        self.assertEqual(self._python_config(python_cwd)["folders"], {"home": "/actual/home"})
        if NODE_STRIP_TYPES:
            self.assertEqual(self._node_folders(node_cwd), {"home": "/actual/home"})

    def test_atlas_home_env_paths_preserve_raw_current_tilde(self):
        self.env.pop("ATLAS_MEMORY_CONFIG", None)
        # Invalid overrides select the conventional checkout fallback.
        for value in ("relative-kit", "~nonexistent-user/kit"):
            self.env["ATLAS_HOME"] = value
            expected = {"home": str(REPO / "memory" / "home"),
                        "kit": str(REPO / "memory" / "kit")}
            self.assertEqual(self._python_config()["folders"], expected)
            if NODE_STRIP_TYPES:
                self.assertEqual(self._node_folders(), expected)

        self.env["ATLAS_HOME"] = "~/link/../kit"
        expected = {"home": str(self.home) + "/link/../kit/memory/home",
                    "kit": str(self.home) + "/link/../kit/memory/kit"}
        self.assertEqual(self._python_config()["folders"], expected)
        if NODE_STRIP_TYPES:
            self.assertEqual(self._node_folders(), expected)
        self.env["ATLAS_HOME"] = "~"
        expected = {"home": str(self.home / "memory" / "home"),
                    "kit": str(self.home / "memory" / "kit")}
        self.assertEqual(self._python_config()["folders"], expected)
        if NODE_STRIP_TYPES:
            self.assertEqual(self._node_folders(), expected)

    @unittest.skipUnless(NODE_STRIP_TYPES, "Node >=22.6 needed to import TS directly")
    def test_symlink_parent_traversal_before_realpath_both_runtimes(self):
        branch = self.home / "branch"
        nested = branch / "nested"
        nested.mkdir(parents=True)
        (self.home / "link").symlink_to(nested)
        actual = branch / "memory"
        actual.mkdir()
        lexical = self.home / "memory"
        lexical.mkdir()
        actual_file = actual / "x.md"
        lexical_file = lexical / "x.md"
        actual_file.write_text("synthetic actual")
        lexical_file.write_text("synthetic lexical")
        targets = [str(actual_file), str(lexical_file), str(self.home) + "/link/../memory/x.md"]
        self.config_results({"folders": {"home": "~/link/../memory"}})
        self._assert_confinement_parity(targets, [True, False, True])
        # A path with a missing intermediate directory is not reachable;
        # neither side may widen access via lexical normalization.
        self.config_results({"folders": {"home": "~/not-created/../memory"}})
        self._assert_confinement_parity(targets, [False, False, False])

    def _assert_confinement_parity(self, targets, expected):
        python = subprocess.run(
            [sys.executable, "-c",
             "import apply_distill as ad, json; print(json.dumps([ad._assert_under_known_root(p) for p in " + repr(targets) + "]))"],
            cwd=REPO / "scripts", env=self.env, capture_output=True, text=True, check=True)
        self.assertEqual(json.loads(python.stdout), expected)
        self.assertEqual(self._node_json(json.dumps(targets) + ".map(isUnderKnownMemoryRoot)"), expected)

    @unittest.skipUnless(NODE_STRIP_TYPES, "Node >=22.6 needed to import TS directly")
    def test_real_read_and_write_path_confinement_stays_aligned(self):
        root = self.home / "memory with spaces" / "home"
        root.mkdir(parents=True)
        inside = root / "inside.md"
        inside.write_text("synthetic")
        outside = self.home / "outside.md"
        outside.write_text("synthetic")
        escaping_link = root / "escaping.md"
        escaping_link.symlink_to(outside)
        self.config_results({"folders": {"home": "~/memory with spaces/home"}})
        targets = [str(inside), str(outside), str(escaping_link)]
        self._assert_confinement_parity(targets, [True, False, False])


if __name__ == "__main__":
    unittest.main()
