#!/usr/bin/env python3
"""
Tests for facade/free_model.py's t-309 pool fallback (ordered free-model pool
+ per-model cooldown, linear fallback, fail-soft to Ollama on exhaustion).

Isolates BOTH the cooldowns store (ATLAS_COOLDOWNS_PATH) and the pool file
(ATLAS_FREE_MODEL_POOL_PATH) to tmp paths via env + importlib.reload, mirroring
test_cooldowns.py's pattern -- never touches the real
$ATLAS_HOME/config/{cooldowns,free_model_pool}.json. No real network calls:
urllib.request.urlopen is mocked throughout.

Run: python3 $ATLAS_HOME/facade/test_free_model_pool.py -v
"""
import importlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
import urllib.error
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cooldowns  # noqa: E402
import free_model  # noqa: E402


def _http_error(code, body="rate limited"):
    return urllib.error.HTTPError(
        url="https://openrouter.ai/api/v1/chat/completions", code=code,
        msg="err", hdrs=None, fp=io.BytesIO(body.encode()))


def _ok_response(text):
    payload = json.dumps({"choices": [{"message": {"content": text}}]}).encode()
    resp = mock.MagicMock()
    resp.read.return_value = payload
    resp.__enter__.return_value = resp
    return resp


class FreeModelPoolTestCase(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="free-model-pool-test-")
        self.cooldowns_path = os.path.join(self.tmpdir, "cooldowns.json")
        self.pool_path = os.path.join(self.tmpdir, "free_model_pool.json")
        self.runtime_path = os.path.join(self.tmpdir, "runtime.json")
        with open(self.pool_path, "w") as f:
            json.dump({"free_pool": ["model-a:free", "model-b:free", "model-c:free"]}, f)
        with open(self.runtime_path, "w") as f:
            json.dump({}, f)  # no openrouter_model override -> isolates pool-only tests
            # from the REAL $ATLAS_HOME/config/runtime.json, which sets one for live use.

        self._old_env = {
            k: os.environ.get(k) for k in
            ("ATLAS_COOLDOWNS_PATH", "ATLAS_FREE_MODEL_POOL_PATH",
             "ATLAS_FREE_OR_MODEL", "OPENROUTER_API_KEY")
        }
        os.environ["ATLAS_COOLDOWNS_PATH"] = self.cooldowns_path
        os.environ["ATLAS_FREE_MODEL_POOL_PATH"] = self.pool_path
        os.environ.pop("ATLAS_FREE_OR_MODEL", None)
        os.environ["OPENROUTER_API_KEY"] = "test-key"
        importlib.reload(cooldowns)
        importlib.reload(free_model)
        # Point the module's CFG at an isolated tmp runtime.json (no env-var hook
        # exists for this path in free_model.py, so patch the module global
        # directly -- same isolation goal as the ATLAS_*_PATH env vars above).
        self._old_cfg = free_model.CFG
        free_model.CFG = self.runtime_path

    def tearDown(self):
        for k, v in self._old_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        importlib.reload(cooldowns)
        importlib.reload(free_model)
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    # ── pool ordering ────────────────────────────────────────────────────

    def test_candidates_reflect_pool_file_order(self):
        self.assertEqual(
            free_model._or_candidates(), ["model-a:free", "model-b:free", "model-c:free"])

    def test_env_override_tried_first_then_pool(self):
        os.environ["ATLAS_FREE_OR_MODEL"] = "override-model:free"
        self.assertEqual(
            free_model._or_candidates(),
            ["override-model:free", "model-a:free", "model-b:free", "model-c:free"])

    def test_missing_pool_file_falls_back_to_builtin_default(self):
        os.environ["ATLAS_FREE_MODEL_POOL_PATH"] = os.path.join(self.tmpdir, "nope.json")
        importlib.reload(free_model)  # reload re-reads POOL_PATH from env...
        free_model.CFG = self.runtime_path  # ...but resets CFG too, so re-isolate it
        self.assertEqual(free_model._or_candidates(), free_model._BUILTIN_DEFAULT_POOL)

    def test_corrupt_pool_file_falls_back_to_builtin_default(self):
        with open(self.pool_path, "w") as f:
            f.write("{not valid json")
        self.assertEqual(free_model._or_candidates(), free_model._BUILTIN_DEFAULT_POOL)

    # ── requirement 1: cooldown skips a rate-limited model ────────────────

    def test_cooldown_skips_a_previously_rate_limited_model(self):
        cooldowns.record_cooldown("model-a:free")  # simulate a recent 429
        with mock.patch("urllib.request.urlopen", return_value=_ok_response("hi")) as m:
            out = free_model._openrouter("prompt")
        self.assertEqual(out, "hi")
        # the FIRST live (non-cooled-down) candidate is model-b, not model-a
        sent_body = json.loads(m.call_args[0][0].data)
        self.assertEqual(sent_body["model"], "model-b:free")

    # ── requirement 2: fallback advances on failure ────────────────────────

    def test_fallback_advances_to_next_model_on_429(self):
        calls = [_http_error(429), _ok_response("second model answered")]

        def fake_urlopen(req, timeout=60):
            result = calls.pop(0)
            if isinstance(result, Exception):
                raise result
            return result

        with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
            out = free_model._openrouter("prompt")
        self.assertEqual(out, "second model answered")
        # model-a should now be recorded as cooled down (it 429'd)
        self.assertTrue(cooldowns.is_cooled_down("model-a:free"))
        self.assertFalse(cooldowns.is_cooled_down("model-b:free"))

    def test_hard_error_does_not_advance_and_propagates(self):
        # a 401 (auth failure) is not transient -- must raise immediately,
        # never silently fall through to the next pool candidate.
        with mock.patch("urllib.request.urlopen", side_effect=_http_error(401, "bad key")):
            with self.assertRaises(urllib.error.HTTPError):
                free_model._openrouter("prompt")
        self.assertFalse(cooldowns.is_cooled_down("model-a:free"))

    # ── requirement 3: pool exhaustion degrades gracefully ─────────────────

    def test_whole_pool_exhausted_raises_runtime_error_not_crash(self):
        with mock.patch("urllib.request.urlopen", side_effect=lambda *a, **k: (_ for _ in ()).throw(_http_error(429))):
            with self.assertRaises(RuntimeError) as ctx:
                free_model._openrouter("prompt")
        self.assertIn("all 3 OpenRouter pool candidates", str(ctx.exception))
        # every candidate should now be cooling down
        for m in ("model-a:free", "model-b:free", "model-c:free"):
            self.assertTrue(cooldowns.is_cooled_down(m))

    def test_pool_exhaustion_falls_through_to_ollama_via_call(self):
        """The end-to-end fail-soft path: every OpenRouter candidate fails ->
        call() must fall back to Ollama and return cleanly, never raise."""
        with mock.patch("urllib.request.urlopen",
                         side_effect=lambda *a, **k: (_ for _ in ()).throw(_http_error(429))), \
             mock.patch.object(free_model, "_ollama", return_value="local ollama answer"):
            text, source = free_model.call("prompt")
        self.assertEqual(text, "local ollama answer")
        self.assertEqual(source, "ollama")

    def test_all_cooled_down_tries_full_list_anyway_fail_open(self):
        """If every candidate is ALREADY in cooldown (not just failing live),
        _openrouter must still attempt the full list rather than hard-refusing
        (cooldown = courtesy backoff, not a circuit breaker)."""
        for m in ("model-a:free", "model-b:free", "model-c:free"):
            cooldowns.record_cooldown(m)
        with mock.patch("urllib.request.urlopen", return_value=_ok_response("still answered")):
            out = free_model._openrouter("prompt")
        self.assertEqual(out, "still answered")


if __name__ == "__main__":
    unittest.main(verbosity=2)
