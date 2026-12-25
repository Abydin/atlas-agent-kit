#!/usr/bin/env python3
"""
Tests for facade/cooldowns.py - t-308 P1 (backoff cooldown memory) + P2
(transient-error classification).

Every test points ATLAS_COOLDOWNS_PATH at an isolated tmp file (via
setUp/tearDown env + a fresh `importlib.reload(cooldowns)` so the module
re-reads the env var) - never the real $ATLAS_HOME/config/cooldowns.json.
No network calls anywhere in this file.

Run: python3 $ATLAS_HOME/facade/test_cooldowns.py -v
"""
import datetime
import importlib
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cooldowns  # noqa: E402


def _read(path):
    with open(path) as f:
        return json.load(f)


def _write(path, data):
    with open(path, "w") as f:
        json.dump(data, f)


class CooldownsTestCase(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="cooldowns-test-")
        self.path = os.path.join(self.tmpdir, "cooldowns.json")
        self._old_env = os.environ.get("ATLAS_COOLDOWNS_PATH")
        os.environ["ATLAS_COOLDOWNS_PATH"] = self.path
        importlib.reload(cooldowns)

    def tearDown(self):
        if self._old_env is None:
            os.environ.pop("ATLAS_COOLDOWNS_PATH", None)
        else:
            os.environ["ATLAS_COOLDOWNS_PATH"] = self._old_env
        importlib.reload(cooldowns)
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    # ── is_cooled_down / record_cooldown ──────────────────────────────────

    def test_not_cooled_down_when_no_entry(self):
        self.assertFalse(cooldowns.is_cooled_down("some-model"))

    def test_record_then_is_cooled_down_true(self):
        cooldowns.record_cooldown("m1")
        self.assertTrue(cooldowns.is_cooled_down("m1"))

    def test_cooled_down_false_after_window_passes(self):
        cooldowns.record_cooldown("m1")
        # manually rewrite 'until' into the past to simulate window expiry
        data = _read(self.path)
        past = (datetime.datetime.now(datetime.timezone.utc)
                 - datetime.timedelta(seconds=1))
        data["m1"]["until"] = past.isoformat().replace("+00:00", "Z")
        _write(self.path, data)
        self.assertFalse(cooldowns.is_cooled_down("m1"))

    def test_backoff_increases_exponentially(self):
        cooldowns.record_cooldown("m1")
        first = _read(self.path)["m1"]
        self.assertEqual(first["backoff_level"], 1)
        cooldowns.record_cooldown("m1")
        second = _read(self.path)["m1"]
        self.assertEqual(second["backoff_level"], 2)
        # level 1 -> cooldown should be 4000ms, strictly further out than
        # level 0's 2000ms (compare via the recorded 'until' deltas)
        t0 = cooldowns._parse_until(first["until"])
        t1 = cooldowns._parse_until(second["until"])
        self.assertGreater(t1, t0)

    def test_backoff_level_caps_at_15(self):
        for _ in range(30):
            cooldowns.record_cooldown("m1")
        entry = _read(self.path)["m1"]
        self.assertEqual(entry["backoff_level"], 15)

    def test_cooldown_duration_caps_at_5_minutes(self):
        for _ in range(30):
            cooldowns.record_cooldown("m1")
        entry = _read(self.path)["m1"]
        until = cooldowns._parse_until(entry["until"])
        now = datetime.datetime.now(datetime.timezone.utc)
        delta = until - now
        # allow a couple seconds of test-execution slack above the 5min cap
        self.assertLessEqual(delta, datetime.timedelta(minutes=5, seconds=5))
        self.assertGreater(delta, datetime.timedelta(minutes=4, seconds=50))

    # ── clear_cooldown ───────────────────────────────────────────────────

    def test_clear_cooldown_resets(self):
        cooldowns.record_cooldown("m1")
        self.assertTrue(cooldowns.is_cooled_down("m1"))
        cooldowns.clear_cooldown("m1")
        self.assertFalse(cooldowns.is_cooled_down("m1"))
        # backoff_level should be gone entirely (reset to 0 == no entry)
        data = _read(self.path)
        self.assertNotIn("m1", data)

    def test_clear_cooldown_noop_when_nothing_to_clear(self):
        # must not raise, must not create the file
        cooldowns.clear_cooldown("never-recorded")
        self.assertFalse(os.path.exists(self.path))

    # ── fail-open behavior ───────────────────────────────────────────────

    def test_fail_open_on_missing_file(self):
        self.assertFalse(os.path.exists(self.path))
        self.assertFalse(cooldowns.is_cooled_down("m1"))

    def test_fail_open_on_garbage_file(self):
        with open(self.path, "w") as f:
            f.write("{not valid json::: ")
        self.assertFalse(cooldowns.is_cooled_down("m1"))

    def test_fail_open_on_garbage_until_stamp(self):
        with open(self.path, "w") as f:
            json.dump({"m1": {"until": "not-a-date", "backoff_level": 3}}, f)
        self.assertFalse(cooldowns.is_cooled_down("m1"))

    def test_fail_open_on_non_dict_entry(self):
        with open(self.path, "w") as f:
            json.dump({"m1": "garbage-string-not-a-dict"}, f)
        self.assertFalse(cooldowns.is_cooled_down("m1"))

    def test_record_cooldown_survives_garbage_existing_file(self):
        with open(self.path, "w") as f:
            f.write("not json at all")
        # should not raise, should end up with a clean valid entry
        cooldowns.record_cooldown("m1")
        data = _read(self.path)
        self.assertEqual(data["m1"]["backoff_level"], 1)

    # ── atomic write ─────────────────────────────────────────────────────

    def test_write_is_atomic_no_tmp_leftover(self):
        cooldowns.record_cooldown("m1")
        leftovers = [f for f in os.listdir(self.tmpdir) if f.startswith(".cooldowns.")]
        self.assertEqual(leftovers, [])

    def test_multiple_models_coexist(self):
        cooldowns.record_cooldown("m1")
        cooldowns.record_cooldown("m2")
        self.assertTrue(cooldowns.is_cooled_down("m1"))
        self.assertTrue(cooldowns.is_cooled_down("m2"))
        cooldowns.clear_cooldown("m1")
        self.assertFalse(cooldowns.is_cooled_down("m1"))
        self.assertTrue(cooldowns.is_cooled_down("m2"))


class TransientErrorClassifierTestCase(unittest.TestCase):
    def test_429_is_transient(self):
        self.assertTrue(cooldowns.is_transient_error(status=429, body=""))

    def test_503_is_transient(self):
        self.assertTrue(cooldowns.is_transient_error(status=503, body=""))

    def test_overloaded_body_is_transient(self):
        self.assertTrue(cooldowns.is_transient_error(
            status=500, body="Error: the model is currently OVERLOADED, try again"))

    def test_rate_limit_phrase_transient(self):
        self.assertTrue(cooldowns.is_transient_error(
            status=200, body="you have hit the rate limit for this key"))

    def test_quota_phrase_is_transient(self):
        self.assertTrue(cooldowns.is_transient_error(status=402, body="quota exceeded"))

    def test_capacity_phrase_is_transient(self):
        self.assertTrue(cooldowns.is_transient_error(
            status=500, body="insufficient capacity right now"))

    def test_temporarily_unavailable_is_transient(self):
        self.assertTrue(cooldowns.is_transient_error(
            status=500, body="service temporarily unavailable"))

    def test_400_auth_error_not_transient(self):
        self.assertFalse(cooldowns.is_transient_error(
            status=400, body="invalid request: missing required field 'model'"))

    def test_401_auth_error_not_transient(self):
        self.assertFalse(cooldowns.is_transient_error(
            status=401, body="invalid API key provided"))

    def test_no_status_no_matching_phrase_not_transient(self):
        self.assertFalse(cooldowns.is_transient_error(status=None, body="unknown failure"))

    def test_empty_body_not_transient_without_status(self):
        self.assertFalse(cooldowns.is_transient_error(status=200, body=""))


if __name__ == "__main__":
    unittest.main(verbosity=2)
