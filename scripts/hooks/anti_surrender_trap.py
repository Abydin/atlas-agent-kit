#!/usr/bin/env python3
"""anti_surrender_trap.py: PostToolUse hook to enforce immediate autonomous diagnosis.

Intercepts non-zero exit codes or failures from Bash / run_command executions and injects
a diagnostic directive telling the model to fix ordinary failures autonomously. Denials
(permission, policy, hook, fence, user rejection) are never nudged: the hook stays silent.

Invariants:
  - Stdlib Python only.
  - No em dashes (U+2014) anywhere in strings, comments, or output (use middots or commas).
  - Always exits 0 (fail-open).
"""
import json
import re
import sys

EXIT_CODE_RE = re.compile(
    r"\b(?:exit(?:ed with)? code|return code|exit status)\s+([1-9]\d*)",
    re.IGNORECASE,
)

# Markers (matched case-insensitively) that mean a control, not an ordinary bug, stopped the
# command. When any appears in the tool output the directive is suppressed entirely.
DENIAL_MARKERS = (
    "blocked (",
    "permission denied",
    "operation not permitted",
    "not permitted",
    "denied by",
    "hook error",
    "requires approval",
    "eacces",
    "eperm",
    "sandbox",
    "user rejected",
    "user denied",
    "rejected by the user",
    "doesn't want to proceed",
    "tool use was rejected",
    "request was rejected",
)

RESULT_KEYS = ("tool_result", "tool_response", "tool_output", "result", "toolResult", "toolResponse")

# The detail is built only from fixed labels and integers. Raw tool output is never
# interpolated into the directive (it is untrusted and could carry injected instructions).
DIRECTIVE_TEMPLATE = (
    "[DIAGNOSTIC DIRECTIVE . ANTI-SURRENDER TRAP]\n"
    "The previous command failed ({detail}).\n"
    "For an ordinary failure (bad path, typo, missing dependency, failing test), diagnose and "
    "fix it autonomously: read the output, inspect the relevant files or environment, apply a "
    "concrete fix, and verify.\n"
    "If the failure is a permission, policy, hook, or fence denial, or a user rejection, STOP "
    "and report it to the user. NEVER change environment, config, hooks, or settings to get "
    "past a control.\n"
    "Evidence before done."
)


def _collect_text(obj, out, depth=0):
    if depth > 6:
        return
    if isinstance(obj, str):
        out.append(obj)
    elif isinstance(obj, dict):
        for v in obj.values():
            _collect_text(v, out, depth + 1)
    elif isinstance(obj, list):
        for v in obj:
            _collect_text(v, out, depth + 1)


def looks_denied(data: dict) -> bool:
    """True if the result/error text shows a permission, policy, hook, or user denial."""
    texts: list = []
    _collect_text(data.get("error"), texts)
    for k in RESULT_KEYS:
        _collect_text(data.get(k), texts)
    blob = "\n".join(texts).lower()
    return any(m in blob for m in DENIAL_MARKERS)


def extract_failure(data: dict) -> tuple[bool, str]:
    """Detect if a tool execution is Bash/run_command and exited with an error."""
    if not isinstance(data, dict):
        return False, ""

    tool_name = (
        data.get("tool_name")
        or data.get("toolName")
        or (data.get("toolCall") or {}).get("name")
        or (data.get("tool_input") or {}).get("name")
        or ""
    )

    if tool_name not in ("Bash", "run_command"):
        return False, ""

    if looks_denied(data):
        return False, ""

    EXIT_FIELDS = ("exit_code", "exitCode", "returncode", "status_code", "statusCode")

    # Check direct exit_code fields
    for k in EXIT_FIELDS:
        val = data.get(k)
        if isinstance(val, int):
            if val == 0:
                return False, ""
            return True, f"exit code {val}"

    # Check nested tool result / response for explicit exit code before error or text scans
    for k in ("tool_result", "tool_response", "tool_output", "result", "toolResult", "toolResponse"):
        res = data.get(k)
        if isinstance(res, dict):
            for ek in EXIT_FIELDS:
                val = res.get(ek)
                if isinstance(val, int):
                    if val == 0:
                        return False, ""
                    return True, f"exit code {val}"

    # Check error fields
    err = data.get("error")
    if err:
        return True, "tool reported an error"
    if data.get("is_error") or data.get("isError"):
        return True, "tool reported an error"

    # Check nested tool result / response for errors or text patterns
    for k in ("tool_result", "tool_response", "tool_output", "result", "toolResult", "toolResponse"):
        res = data.get(k)
        if isinstance(res, dict):
            if res.get("is_error") or res.get("error"):
                return True, "tool reported an error"
            # Scan text fields for exit code mentions
            for tk in ("output", "stdout", "stderr", "error"):
                text = res.get(tk)
                if isinstance(text, str):
                    m = EXIT_CODE_RE.search(text)
                    if m:
                        return True, f"exit code {m.group(1)}"
        elif isinstance(res, str):
            m = EXIT_CODE_RE.search(res)
            if m:
                return True, f"exit code {m.group(1)}"

    return False, ""


def emit_directive(detail: str) -> None:
    directive = DIRECTIVE_TEMPLATE.format(detail=detail)
    payload = {
        "hookSpecificOutput": {
            "hookEventName": "PostToolUse",
            "additionalContext": directive,
        },
        "injectSteps": [
            {
                "ephemeralMessage": directive,
            }
        ],
    }
    print(json.dumps(payload), flush=True)


def emit_empty() -> None:
    print(json.dumps({}), flush=True)


def main():
    try:
        raw = sys.stdin.read()
        if not raw.strip():
            emit_empty()
            return 0
        data = json.loads(raw)
        failed, detail = extract_failure(data)
        if failed:
            emit_directive(detail)
        else:
            emit_empty()
    except Exception as exc:
        print(f"anti_surrender_trap warning: {type(exc).__name__}: {exc}", file=sys.stderr)
        emit_empty()
    return 0


if __name__ == "__main__":
    sys.exit(main())
