#!/usr/bin/env python3
"""PreToolUse gate (memory audit 2026-09-03, ENFORCE #7): warn when a fetch
targets a known-cached aggregate endpoint instead of the authoritative
source, for the specific case that actually bit us.

Incident: reported PyPI showing version 0.1.0 after publishing 0.2.0,
because the check read the cached aggregate JSON endpoint
(pypi.org/pypi/<pkg>/json) instead of the authoritative PEP 503 simple
index (pypi.org/simple/<pkg>/), which is not CDN-cached the same way.
Rule: feedback-verify-before-outward-send, feedback-verify-tool-state-
before-claiming.

WHY THIS SHAPE, NOT SESSION-STATE TRACKING: the specced rule ("before
reporting on published state, was this source checked this session?")
needs the hook to know what counts as "reporting on published state" in
free-text model output, and to track a was-checked flag across an entire
session. Neither is reliably implementable from a PreToolUse hook, which
only sees ONE tool call at a time with no memory of prior turns' outward
text. So this gate does NOT attempt that. Instead it does the one thing
that is genuinely machine-checkable: recognize the SPECIFIC known-cached
endpoint pattern that caused the actual incident, and warn toward the
authoritative alternative at the moment of the fetch, before a stale read
ever reaches the model's reasoning.

GAP (report honestly, this is the important part): this covers PyPI's
aggregate JSON endpoint only. It does NOT cover:
  - npm's registry.npmjs.org/<pkg> endpoint (also known to lag on CDN)
  - GitHub's /releases/latest API (can serve a stale cache)
  - Any other "authoritative vs. cached" split not yet hit as an incident
  - Session-level tracking of "was ANY source checked this session" before
    an outward report, which the specced rule actually asked for
This gate only prevents the exact failure mode that already happened once;
a new class of cached-vs-authoritative confusion on a different service
will not be caught until it becomes its own incident and its own pattern
here. Narrower than the spec, on purpose, because the broader version
cannot be built reliably.

Contract: read tool_input JSON on stdin (WebFetch: {url, prompt}), write
hookSpecificOutput JSON to stdout, ALWAYS exit 0. Never denies.
"""
import json
import re
import sys

# pypi.org/pypi/<name>/json (bare) and pypi.org/pypi/<name>/<version>/json
# both exist; only the BARE aggregate form is the one that lagged. The
# per-version form is not the cached aggregate and is left alone.
PYPI_AGGREGATE_RE = re.compile(
    r"^https?://pypi\.org/pypi/([^/]+)/json/?(?:\?.*)?$"
)


def _emit(reason=None):
    out = {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "allow"}}
    if reason:
        out["hookSpecificOutput"]["permissionDecisionReason"] = reason
    print(json.dumps(out), flush=True)


def main():
    try:
        data = json.loads(sys.stdin.read())
    except Exception:
        _emit()
        return

    url = (data.get("tool_input") or {}).get("url", "") or ""
    m = PYPI_AGGREGATE_RE.match(url.strip())
    if not m:
        _emit()
        return

    pkg = m.group(1)
    _emit(
        f"VERIFY-PUBLISHED-STATE: {url} is PyPI's cached aggregate JSON "
        "endpoint, known to lag behind a fresh publish (this caused a real "
        "wrong report: PyPI showed 0.1.0 after 0.2.0 was already live). "
        f"For the CURRENT published version, use the authoritative simple "
        f"index instead: https://pypi.org/simple/{pkg}/ . Not blocked, "
        "your call if the aggregate endpoint is fine for this check."
    )


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(f"verify_published_state_gate error: {type(e).__name__}: {e}", file=sys.stderr)
        sys.exit(0)
    sys.exit(0)
