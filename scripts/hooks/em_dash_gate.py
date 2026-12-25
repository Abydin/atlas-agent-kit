#!/usr/bin/env python3
"""PreToolUse gate (t-361): block an em dash (U+2014) in anything an
outside party can see. Two surfaces:

1. OUTWARD SENDS: commit messages, PR title/body, Gmail drafts, Slack
   sends, chat sends.
2. FILE CONTENT (added 2026-09-07): Edit/Write into a file another human
   reads, which in practice means source in any repo.

Surface 2 exists because surface 1 alone let 35 em dashes into five files
of a chat integration. The MESSAGES were clean, because that is what
this gate covered; the files were not, because nothing checked them. A
pre-push review caught it. That is the reminder-versus-enforcement failure
this hook was written to end, reappearing one layer down.

the user's PRIVATE surfaces stay exempt (EXEMPT_PREFIXES): memory files,
CLAUDE.md, atlas-session.md, ~/.claude, any directory listed in ATLAS_EM_DASH_EXEMPT,
and scratch directories. Em dashes are fine there and this gate must never
fire on them. Everything else is treated as outside-visible, per "when
unsure, treat it as outside-visible".

Guard, not a wall: a session marker (~/.claude/atlas-goahead/em-dash) lets
a call through for a rare legitimate exception.

Rule enforced: "No em dash in anything an outside party can see." (see docs/SAFETY-MODEL.md)

Contract: read tool_input JSON on stdin, write hookSpecificOutput JSON to
stdout, ALWAYS exit 0.
"""
import json
import os
import shlex
import sys

MARKER = os.path.expanduser("~/.claude/atlas-goahead/em-dash")
EM_DASH = "\u2014"

# Bash invocations whose text is outward-facing. MATCHED BY COMMAND
# POSITION, NOT SUBSTRING. The first version used substring matching, so
# any command that merely CONTAINED one of these phrases in quoted data, a
# heredoc, an echo, or a grep pattern got scanned and could be wrongly
# denied. That fired for real on 2026-09-07 while editing this very file,
# because the new docstring describes what the gate covers. git_push_gate.py
# had already learned this lesson; this mirrors its tokenizing approach.
BASH_TRIGGERS = (("git", "commit"), ("gh", "pr", "create"), ("gh", "pr", "edit"))
SEPARATORS = {";", "&&", "||", "|", "&", "(", ")"}


def _is_message_command(command):
    """True iff a command SEGMENT is a real commit / PR-message invocation."""
    try:
        lex = shlex.shlex(command, posix=True, punctuation_chars=";&|()")
        lex.whitespace_split = True
        tokens = list(lex)
    except ValueError:
        # Unparseable (unbalanced quotes). Fail toward scanning: a missed
        # scan silently ships a violation, a spurious one is overridable.
        return True

    segments, seg = [], []
    for t in tokens:
        if t in SEPARATORS:
            segments.append(seg); seg = []
        else:
            seg.append(t)
    segments.append(seg)

    for seg in segments:
        if not seg:
            continue
        head, rest = seg[0], [a for a in seg[1:] if not a.startswith("-")]
        base = head.rsplit("/", 1)[-1]
        for trigger in BASH_TRIGGERS:
            if base == trigger[0] and rest[:len(trigger) - 1] == list(trigger[1:]):
                return True
    return False

# Explicit allowlist of non-Bash tools treated as outward sends. Defense in
# depth: don't rely solely on the settings.json matcher. If this script is
# ever invoked for a tool outside this list (e.g. Edit/Write on a private
# memory file), it must stay silent, never deny.
OUTWARD_SEND_TOOLS = {
    "mcp__claude_ai_Gmail__create_draft",
    "mcp__claude_ai_Gmail__update_draft",
    "mcp__claude_ai_Slack__slack_send_message",
    "mcp__claude_ai_Slack__slack_send_message_draft",
    "mcp__claude_ai_Slack__slack_schedule_message",
    "mcp__chat__send_message",
}

# Tools that write file content.
FILE_WRITE_TOOLS = {"Write", "Edit", "NotebookEdit"}

# Private surfaces. An em dash here is explicitly allowed by the house rule,
# so the gate stays silent. Compared as absolute-path prefixes.
# Extra private directories come from ATLAS_EM_DASH_EXEMPT (colon-separated).
_EXTRA_EXEMPT = [p for p in os.environ.get("ATLAS_EM_DASH_EXEMPT", "").split(":") if p]
EXEMPT_PREFIXES = tuple(os.path.expanduser(p) for p in (
    "~/.claude/",
    "~/.config/atlas/",
    "/tmp/",
    "/private/tmp/",
    "/var/folders/",
    *_EXTRA_EXEMPT,
))

# A path segment marking a memory store wherever it lives.
EXEMPT_SEGMENTS = ("/memory/",)


# Generated machine state that merely LIVES in a repo. NARROWED 2026-09-23:
# The user scoped the rule to "prose a person reads", not "lives in a repo":
#   "the em dashes check is for when you want to send a text out that other
#    people will see."
# A JSON task board or an agent's learned playbook is not text being sent to
# anyone, so normalising it is churn that buries the real diff. Source files,
# docs, READMEs and UI strings stay gated: surface 2 above was added because
# user-facing strings in SOURCE went unchecked, and that case is unchanged.
GENERATED_JSON_DIRS = ("/data/", "/fixtures/", "/__snapshots__/", "/.cache/")
GENERATED_SUFFIXES = ("/skills/learned.md", ".snap")


def _is_generated_state(path):
    """True for machine-written state, which no one reads as writing."""
    if not path:
        return False
    p = os.path.abspath(os.path.expanduser(path))
    if p.endswith(GENERATED_SUFFIXES):
        return True
    # Only JSON inside a state directory: a .py or .md in data/ is still source.
    return p.endswith(".json") and any(seg in p for seg in GENERATED_JSON_DIRS)


def _is_private_surface(path):
    """True when this file is one the user alone reads."""
    if not path:
        return True  # no path to judge, never our call to make
    p = os.path.abspath(os.path.expanduser(path))
    if p.startswith(EXEMPT_PREFIXES) or any(seg in p for seg in EXEMPT_SEGMENTS):
        return True
    return os.path.basename(p) in ("CLAUDE.md", "atlas-session.md", "MEMORY.md")


def _strings_in(obj):
    """Yield every string leaf value in a nested dict/list structure."""
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, dict):
        for v in obj.values():
            yield from _strings_in(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from _strings_in(v)


def _emit(decision: str, reason: str = "") -> None:
    out = {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": decision}}
    if reason:
        out["hookSpecificOutput"]["permissionDecisionReason"] = reason
    print(json.dumps(out), flush=True)


try:
    data = json.loads(sys.stdin.read())
    tool_name = data.get("tool_name", "")
    tool_input = data.get("tool_input") or {}

    if tool_name == "Bash":
        command = tool_input.get("command", "") or ""
        if not _is_message_command(command):
            sys.exit(0)  # not a commit or PR-message command
        found = EM_DASH in command
    elif tool_name in OUTWARD_SEND_TOOLS:
        found = any(EM_DASH in s for s in _strings_in(tool_input))
    elif tool_name in FILE_WRITE_TOOLS:
        target = tool_input.get("file_path", "")
        if _is_private_surface(target) or _is_generated_state(target):
            sys.exit(0)
        # Only the text being written IN, never old_string: removing an
        # existing em dash must not be blocked by its own presence.
        written = [tool_input.get(k, "") for k in ("content", "new_string", "new_source")]
        found = any(isinstance(v, str) and EM_DASH in v for v in written)
    else:
        sys.exit(0)  # unrecognized tool -- never our call to make, stay silent

    if not found:
        sys.exit(0)

    if os.path.exists(MARKER):
        _emit("allow")
        sys.exit(0)

    _emit(
        "deny",
        "RULE: no em dash (U+2014) in anything an outside party can see. Use "
        f"a middot or a comma instead. `touch {MARKER}` overrides for a rare exception.",
    )
    sys.exit(0)

except Exception as e:
    print(f"em_dash_gate error: {type(e).__name__}: {e}", file=sys.stderr)
    sys.exit(0)
