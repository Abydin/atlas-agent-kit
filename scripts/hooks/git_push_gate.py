#!/usr/bin/env python3
"""PreToolUse gate (t-361): block a real `git push` / `gh pr create`
invocation unless a session go-ahead marker is present. Guard, not a wall:
presence of the marker (~/.claude/atlas-goahead/git-push) lets the call
through.

Rule enforced: "Never git push or gh pr create without an explicit go-ahead
this session." (see docs/SAFETY-MODEL.md)

MATCH BY COMMAND POSITION, NOT SUBSTRING. An earlier version matched the
substring "git push" / "gh pr create" anywhere in the command, so a command
that merely CONTAINED that phrase in quoted data, an `echo`, a `grep`
pattern, or a commit message got wrongly blocked. This version
shell-tokenizes the command (quotes respected) and only fires when a command
segment is an actual `git ... push` or `gh pr create` invocation. Fails open
(allow) on any parse error, always exits 0.

Contract: read tool_input JSON on stdin, write hookSpecificOutput JSON to
stdout, ALWAYS exit 0 (the decision lives in the JSON body, not the exit code).
"""
import json
import os
import re
import shlex
import sys

MARKER = os.path.expanduser("~/.claude/atlas-goahead/git-push")
ENV_ASSIGN_RE = re.compile(r"^\w+=")
SEPARATORS = {";", "&&", "||", "|", "&", "(", ")", "\n"}
SKIP_LEADING = {"!", "{", "}", "then", "do", "else", "time", "command", "exec"}
# git global flags that consume the following token as their value.
GIT_VALUE_FLAGS = {"-C", "-c", "--git-dir", "--work-tree", "--namespace",
                   "--exec-path", "--super-prefix"}


def _emit(decision, reason=""):
    out = {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": decision}}
    if reason:
        out["hookSpecificOutput"]["permissionDecisionReason"] = reason
    print(json.dumps(out), flush=True)


def _tokens(command):
    lex = shlex.shlex(command, posix=True, punctuation_chars=";&|()")
    lex.whitespace_split = True
    return list(lex)


def _git_subcommand(args):
    """First non-flag token after `git`, i.e. the subcommand."""
    i = 0
    while i < len(args):
        a = args[i]
        if a.startswith("-"):
            i += 2 if (a in GIT_VALUE_FLAGS and "=" not in a) else 1
        else:
            return a
    return None


def _segment_is_push(seg):
    i = 0
    while i < len(seg) and (ENV_ASSIGN_RE.match(seg[i]) or seg[i] in SKIP_LEADING):
        i += 1
    if i >= len(seg):
        return False
    head = seg[i]
    rest = seg[i + 1:]
    if head == "git" or head.endswith("/git"):
        return _git_subcommand(rest) == "push"
    if head == "gh" or head.endswith("/gh"):
        nonflag = [a for a in rest if not a.startswith("-")]
        return nonflag[:2] == ["pr", "create"]
    return False


def _is_real_push(command):
    try:
        tokens = _tokens(command)
    except ValueError:
        return bool(re.search(r"(?:^|[\n;&|(]|&&|\|\|)\s*(?:\w+=\S+\s+)*(?:git\s+push|gh\s+pr\s+create)\b", command))
    seg = []
    for t in tokens:
        if t in SEPARATORS:
            if _segment_is_push(seg):
                return True
            seg = []
        else:
            seg.append(t)
    return _segment_is_push(seg)


try:
    data = json.loads(sys.stdin.read())
    command = (data.get("tool_input") or {}).get("command", "") or ""

    if not _is_real_push(command):
        sys.exit(0)  # not a push/PR command; stay silent

    if os.path.exists(MARKER):
        _emit("allow")
        sys.exit(0)

    _emit(
        "deny",
        "RULE: never `git push` or `gh pr create` without an explicit go-ahead "
        f"this session. Ask the user, then `touch {MARKER}` to authorize.",
    )
    sys.exit(0)

except Exception as e:
    print(f"git_push_gate error: {type(e).__name__}: {e}", file=sys.stderr)
    sys.exit(0)
