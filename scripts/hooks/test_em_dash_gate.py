#!/usr/bin/env python3
"""Behaviour tests for em_dash_gate.py.

Exists because the 2026-09-23 narrowing (generated state exempted) could
silently reopen the case surface 2 of the gate was built for: user-facing
strings in SOURCE going unchecked. These tests pin both directions.

NOTE for anyone editing this file: the em dash is U+2014 == chr(8212). An
earlier version of this test used chr(8213) by accident, which is a
HORIZONTAL BAR, so every deny case passed a clean string and the whole
suite reported the gate was broken when it was fine. Build the character
from chr(8212) and assert it, never eyeball it.

    python3 -m pytest test_em_dash_gate.py -q
"""
import json
import os
import subprocess

import pytest

GATE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "em_dash_gate.py")
EM = chr(8212)
assert ord(EM) == 0x2014, "EM must be U+2014 EM DASH"
TXT = "a line with an " + EM + " em dash in it"
REPO = "/home/user/atlas-agent-kit"


def decide(tool, tool_input):
    r = subprocess.run(
        ["python3", GATE],
        input=json.dumps({"tool_name": tool, "tool_input": tool_input}),
        capture_output=True, text=True, timeout=20,
    )
    if not r.stdout.strip():
        return "allow"
    return json.loads(r.stdout)["hookSpecificOutput"]["permissionDecision"]


@pytest.mark.skipif(os.path.exists(os.path.expanduser("~/.claude/atlas-goahead/em-dash")),
                    reason="override marker set; the gate is intentionally bypassed")
@pytest.mark.parametrize("path", [
    f"{REPO}/browser/formapply/fill.js",
    f"{REPO}/README.md",
    f"{REPO}/data/loader.py",        # source that merely sits in a state dir
    f"{REPO}/config/models.json",    # config is read by a human
])
def test_source_and_docs_still_blocked(path):
    assert decide("Write", {"file_path": path, "content": TXT}) == "deny"


@pytest.mark.skipif(os.path.exists(os.path.expanduser("~/.claude/atlas-goahead/em-dash")),
                    reason="override marker set; the gate is intentionally bypassed")
@pytest.mark.parametrize("path", [
    f"{REPO}/data/approvals.json",
    f"{REPO}/data/tasks_archive.json",
    f"{REPO}/agents/ares/skills/learned.md",
    f"{REPO}/x/__snapshots__/a.snap",
])
def test_generated_state_is_exempt(path):
    assert decide("Write", {"file_path": path, "content": TXT}) == "allow"


def test_private_surfaces_exempt():
    assert decide("Write", {"file_path": "/home/user/.claude/projects/x/memory/a.md",
                            "content": TXT}) == "allow"


@pytest.mark.skipif(os.path.exists(os.path.expanduser("~/.claude/atlas-goahead/em-dash")),
                    reason="override marker set; the gate is intentionally bypassed")
def test_outward_sends_still_blocked():
    assert decide("Bash", {"command": 'git commit -m "adds a ' + EM + ' dash"'}) == "deny"
    assert decide("mcp__claude_ai_Gmail__create_draft", {"body": TXT}) == "deny"
    assert decide("mcp__chat__send_message", {"message": TXT}) == "deny"


def test_clean_text_always_allowed():
    assert decide("Bash", {"command": 'git commit -m "clean message"'}) == "allow"
    assert decide("Write", {"file_path": f"{REPO}/README.md", "content": "no dash here"}) == "allow"
