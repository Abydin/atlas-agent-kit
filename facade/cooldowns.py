#!/usr/bin/env python3
"""
cooldowns - per-model backoff cooldown memory + transient-error classification
(t-308, patterns P1/P2, clean-room re-implementation of ideas Hermes scouted
from 9router - no code copied, this is fresh Python against stdlib only).

Shared by router.py and free_model.py so a free model that just rate-limited
or overloaded isn't re-probed on the very next call, and so a capacity error
(not just HTTP 429) still falls through to the next candidate instead of
aborting the whole fallback chain.

State lives in config/cooldowns.json:
  { "<model_id>": {"until": "<iso8601 UTC 'Z'>", "backoff_level": N} }

Backoff: cooldown = min(2000ms * 2**level, 5min); level is capped at 15 so the
exponent (and the file) never grows unbounded even under a long outage.

Fail-open throughout: ANY read/parse error on the store, or a garbage/missing
'until' stamp, is treated as "not cooled down" - a corrupt or absent
cooldowns.json must never block a call. Writes are atomic (temp file + os.replace,
mirroring the pattern already used by atlas_unblock.py / resume_parked.py) so two
agents writing at once can't corrupt the file; this file does not add cross-process
locking on the read-modify-write, matching the same tolerance those callers accept.
"""
import os
_ATLAS_HOME = os.environ.get("ATLAS_HOME") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import json
import tempfile
import datetime

COOLDOWNS_PATH = os.environ.get(
    "ATLAS_COOLDOWNS_PATH", os.path.join(_ATLAS_HOME, "config", "cooldowns.json"))

BASE_MS = 2000
MAX_COOLDOWN = datetime.timedelta(minutes=5)
MAX_LEVEL = 15

TRANSIENT_STATUS = (429, 503)
TRANSIENT_PHRASES = (
    "rate limit",
    "quota exceeded",
    "quota",
    "overloaded",
    "capacity",
    "temporarily unavailable",
)


def _now():
    return datetime.datetime.now(datetime.timezone.utc)


def _load():
    """Fail-open: any error reading/parsing the store -> empty dict (== no
    cooldowns recorded), never an exception that could block a caller."""
    try:
        with open(COOLDOWNS_PATH) as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _write_atomic(data):
    path = COOLDOWNS_PATH
    d = os.path.dirname(path) or "."
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".cooldowns.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
            f.write("\n")
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def _parse_until(raw):
    """Parse an ISO8601 'until' stamp, offset-aware. None on any failure."""
    try:
        dt = datetime.datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return dt
    except (ValueError, TypeError, AttributeError):
        return None


def is_cooled_down(model_id):
    """True if model_id is currently inside its cooldown window. Fail-open:
    missing entry / missing or garbage 'until' -> NOT cooled down."""
    entry = _load().get(model_id)
    if not isinstance(entry, dict):
        return False
    until = _parse_until(entry.get("until"))
    if until is None:
        return False
    return _now() < until


def record_cooldown(model_id):
    """Call on a transient failure for model_id. Reads the current
    backoff_level (default 0), computes cooldown = min(2000ms * 2**level,
    5min), sets until = now + cooldown, bumps backoff_level (capped at 15),
    and atomic-writes the store."""
    data = _load()
    entry = data.get(model_id)
    level = entry.get("backoff_level", 0) if isinstance(entry, dict) else 0
    if not isinstance(level, int) or level < 0:
        level = 0
    cooldown = datetime.timedelta(milliseconds=BASE_MS * (2 ** level))
    if cooldown > MAX_COOLDOWN:
        cooldown = MAX_COOLDOWN
    until = _now() + cooldown
    data[model_id] = {
        "until": until.isoformat().replace("+00:00", "Z"),
        "backoff_level": min(level + 1, MAX_LEVEL),
    }
    _write_atomic(data)


def clear_cooldown(model_id):
    """Call on a SUCCESSFUL call to model_id - resets backoff to zero by
    dropping its entry entirely. No-op (no write) if there was nothing to
    clear, so a healthy model never touches the file."""
    data = _load()
    if model_id in data:
        del data[model_id]
        _write_atomic(data)


def is_transient_error(status=None, body=""):
    """True when this failure looks like a rate-limit / capacity blip worth
    cooling down and falling through to the next candidate for, rather than a
    hard failure (auth, bad request, malformed payload, ...) that should
    propagate immediately. status: HTTP status code if known. body: the
    lowercased-by-us response/error text, checked for known transient phrases
    since some providers return 200-wrapped or non-429 capacity errors."""
    if status in TRANSIENT_STATUS:
        return True
    text = (body or "").lower()
    return any(p in text for p in TRANSIENT_PHRASES)


def safe_http_error_body(e, limit=300):
    """Read an urllib.error.HTTPError body exactly once, decoded, truncated.
    Never raises - a body-reading failure must not mask the original error."""
    try:
        raw = e.read()
        return raw.decode("utf-8", errors="replace")[:limit]
    except Exception:
        return ""
