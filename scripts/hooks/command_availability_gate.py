#!/usr/bin/env python3
"""PreToolUse gate (memory audit 2026-09-03, ENFORCE #9): on Agent dispatch,
scan the prompt for shell commands prescribed in backtick code spans and
warn (never block) if any is not actually available on this system.

Incident: Atlas told a dispatched agent to use `timeout`, which does not
exist on stock macOS (it's a GNU coreutils tool); the agent had to discover
that itself mid-task and route around it. Rule: feedback-reverify-dont-
trust-stale-capability-reads / feedback-absorb-all-capabilities.

FALSE-POSITIVE CARE: this only inspects text inside backtick code spans
(`` `like this` ``), not free prose. A prompt that merely mentions a word
that happens to be a command name in normal sentence text ("time to ship
this") never matches · only text a human/agent would already read as "this
is a command" is checked. Within a span, only the first whitespace-token is
treated as a candidate command name, and only if it looks command-shaped
(lowercase, digits, -, _, ., /) · camelCase identifiers, paths starting with
~ or /, env-var assignments, and known shell keywords/builtins are skipped.

This trades recall for precision on purpose per the task's explicit
instruction ("prefer warning over blocking", "must not block on a word that
happens to be a command name"). It will MISS commands prescribed in prose
without backticks, multi-command pipelines where only the head is checked,
and commands that exist but whose FLAGS don't (e.g. BSD `date` vs GNU
`date --date=`) · those gaps are real and are called out in the report back
to the user, not hidden.

Contract: read tool_input JSON on stdin (Agent tool: {prompt, description,
subagent_type, ...}), write hookSpecificOutput JSON to stdout, ALWAYS exit 0.
Never denies · permissionDecision is "allow" either way; a "warn" case just
carries a permissionDecisionReason so it surfaces to the dispatching model.
"""
import json
import re
import shlex
import shutil
import sys

CODE_SPAN_RE = re.compile(r"`([^`\n]{1,200})`")

# Shell keywords/builtins that are always "available" (they're part of the
# shell grammar, not a PATH lookup) · checking them via shutil.which would
# always report them as missing (bash builtins aren't separate executables).
SHELL_BUILTINS = {
    "cd", "echo", "export", "source", "alias", "if", "then", "fi", "for",
    "do", "done", "while", "until", "exit", "return", "local", "unset",
    "read", "printf", "test", "true", "false", "function", "case", "esac",
    "eval", "exec", "wait", "break", "continue", "let", "declare", "typeset",
    "readonly", "shift", "trap", "ulimit", "umask", "set", "in", "elif",
    "select", "time", "[", "[[", "]]", "]",
}

# A candidate command token must look like a real CLI command name, not an
# English word or code identifier caught inside backticks for other reasons
# (a file name, a variable, a JSON key, a class name). Lowercase word
# characters plus the handful of symbols real CLI tools use in their names.
CANDIDATE_RE = re.compile(r"^[a-z][a-z0-9._-]{1,30}$")


def _emit(reason=None):
    out = {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "allow"}}
    if reason:
        out["hookSpecificOutput"]["permissionDecisionReason"] = reason
    print(json.dumps(out), flush=True)


def _candidate_commands(text):
    """Extract head tokens from backtick code spans that look like shell
    invocations, skipping paths, env assignments, and prose."""
    seen = set()
    for span in CODE_SPAN_RE.findall(text or ""):
        span = span.strip()
        if not span or span.startswith(("~", "/", ".", "$", "#")):
            continue
        if "=" in span.split()[0] if span.split() else False:
            continue  # leading env assignment, e.g. `FOO=bar cmd`
        try:
            tokens = shlex.split(span)
        except ValueError:
            tokens = span.split()
        if not tokens:
            continue
        head = tokens[0]
        if not CANDIDATE_RE.match(head):
            continue
        if head in SHELL_BUILTINS:
            continue
        seen.add(head)
    return seen


def main():
    try:
        data = json.loads(sys.stdin.read())
    except Exception:
        _emit()
        return

    tool_input = data.get("tool_input") or {}
    text = " ".join(
        str(tool_input.get(k, "")) for k in ("prompt", "description")
    )
    if not text.strip():
        _emit()
        return

    candidates = _candidate_commands(text)
    if not candidates:
        _emit()
        return

    missing = sorted(c for c in candidates if shutil.which(c) is None)
    if not missing:
        _emit()
        return

    _emit(
        "COMMAND-AVAILABILITY WARNING: this dispatch prescribes "
        f"{', '.join(f'`{m}`' for m in missing)}, which "
        + ("is" if len(missing) == 1 else "are")
        + f" not found on PATH on this system ({sys.platform}). "
        "Verify it exists (e.g. GNU coreutils tool not present on stock "
        "macOS) before the agent hits it mid-task, or the agent will have "
        "to discover the gap itself. Dispatch is NOT blocked."
    )


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(f"command_availability_gate error: {type(e).__name__}: {e}", file=sys.stderr)
        sys.exit(0)
    sys.exit(0)
