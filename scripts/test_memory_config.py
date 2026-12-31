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
        self.defaults = {
            "home": str(self.atlas / "memory" / "home"),
            "kit": str(self.atlas / "memory" / "kit"),
        }

    def tearDown(self):
        self.tmp.cleanup()

    def config_results(self, value):
        self.config.write_text(json.dumps(value))
        return self._python_config()

    def _python_config(self):
        result = subprocess.run(
            [sys.executable, "-c",
             "import json, memory_config; print(json.dumps(memory_config.load_config()))"],
            cwd=REPO / "scripts", env=self.env, capture_output=True, text=True, check=True)
        return json.loads(result.stdout)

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
            {"folders": {"home": "/synthetic/home"}, "project_roots": {"x": "missing"}},
            {"folders": {"home": "/synthetic/home"}, "project_roots": {"x": "home"}},
        ):
            with self.subTest(value=value):
                python = self.config_results(value)["folders"]
                uri = (REPO / "cockpit/lib/memoryRoots.ts").as_uri()
                script = f'import {{DEFAULT_MEMORY_FOLDERS}} from {json.dumps(uri)}; console.log(JSON.stringify(DEFAULT_MEMORY_FOLDERS));'
                result = subprocess.run(
                    [NODE, "--experimental-strip-types", "--input-type=module", "-e", script],
                    cwd=REPO, env=self.env, capture_output=True, text=True, check=True)
                self.assertEqual(json.loads(result.stdout), python)


if __name__ == "__main__":
    unittest.main()
