#!/usr/bin/env python3
"""Stop hook (memory audit 2026-09-03, ENFORCE #10): surface staged,
uncommitted, or unpushed changes across known work repos at session end.

Rule enforced: implicit ops-hygiene rule (uncommitted-work-alert) ·
work sitting only in a local working tree is one crashed Mac away from
being lost, and nobody remembers to check every repo by hand.

Repo list is DERIVED, not hardcoded: parsed live from the "Workspace map
(local-host)" table in ~/.claude/CLAUDE.md, plus $ATLAS_HOME (Atlas's own repo,
called out separately in that file, not in the table). This means the list
tracks CLAUDE.md automatically instead of going stale the way a hardcoded
list would (the audit's own complaint about the task board applies equally
to a hardcoded repo list here). Rows for Archive (dormant, do-not-modify)
and Ideas (a parametrized path, not one repo) are skipped on purpose.

THROTTLED, NOT EVERY-TURN: Stop fires at the end of EVERY assistant turn,
not once at session end. Without a throttle, a session with WIP sitting in
any tracked repo would re-print this same nag after every single turn until
the work is committed, teaching the user to ignore it (the exact failure
mode the audit is about). A simple mtime marker caps real checks to once
per THROTTLE_SECS regardless of turn count.

Contract: Stop hook, reads session info on stdin (unused). Fails soft.
"""
import json
import os
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
import time

HOME = os.path.expanduser("~")
CLAUDE_MD = os.path.join(HOME, ".claude", "CLAUDE.md")

THROTTLE_SECS = float(os.environ.get("UNCOMMITTED_ALERT_THROTTLE_SECS", "1800"))
MARKER = os.path.join(HOME, ".claude", "hook-state", "uncommitted_work_alert.last")


def _recently_ran():
    try:
        return (time.time() - os.path.getmtime(MARKER)) < THROTTLE_SECS
    except OSError:
        return False


def _touch_marker():
    try:
        os.makedirs(os.path.dirname(MARKER), exist_ok=True)
        open(MARKER, "a").close()
        os.utime(MARKER, None)
    except OSError:
        pass


# Rows in the workspace-map table that are not single git repos and should
# never be scanned even if a future edit adds a backtick path to them.
SKIP_NAME_SUBSTRINGS = ("Archive", "Ideas")

EXTRA_REPOS = [os.path.join(HOME, "atlas-agent-kit")]


def _norm(p):
    return os.path.normpath(p)


def _derive_repo_paths():
    paths = [_norm(p) for p in EXTRA_REPOS]
    try:
        with open(CLAUDE_MD, "r", encoding="utf-8") as fh:
            text = fh.read()
    except OSError:
        return paths

    # Isolate the "Workspace map (local-host)" section only (stop at next ##).
    m = re.search(r"## Workspace map \(local-host\)(.*?)(?=\n## )", text, re.DOTALL)
    if not m:
        return paths
    section = m.group(1)

    for line in section.splitlines():
        if not line.startswith("|"):
            continue
        if any(s in line for s in SKIP_NAME_SUBSTRINGS):
            continue
        path_m = re.search(r"`(~/[^`]+?)`", line)
        if not path_m:
            continue
        raw = path_m.group(1)
        if "<" in raw:  # placeholder path like ~/Documents/Ideas/<name>/
            continue
        expanded = _norm(os.path.expanduser(raw))
        if expanded not in paths:
            paths.append(expanded)
    return paths


def _git(repo, args, timeout=10):
    try:
        out = subprocess.run(
            ["git", "-C", repo] + args, capture_output=True, text=True, timeout=timeout
        )
        return out.returncode, out.stdout.strip(), out.stderr.strip()
    except Exception:
        return 1, "", "exec-error"


def _check_repo(repo):
    if not os.path.isdir(os.path.join(repo, ".git")):
        rc, out, _ = _git(repo, ["rev-parse", "--is-inside-work-tree"])
        if rc != 0 or out != "true":
            return None  # not a git repo (or doesn't exist) · nothing to check

    rc, status, _ = _git(repo, ["status", "--porcelain"])
    dirty = rc == 0 and bool(status)

    rc, ahead, _ = _git(repo, ["rev-list", "--count", "@{u}..HEAD"])
    unpushed = 0
    if rc == 0 and ahead.isdigit():
        unpushed = int(ahead)

    if not dirty and not unpushed:
        return None

    n_changed = len(status.splitlines()) if dirty else 0
    parts = []
    if n_changed:
        parts.append(f"{n_changed} uncommitted change(s)")
    if unpushed:
        parts.append(f"{unpushed} unpushed commit(s)")
    return f"  {repo}: " + ", ".join(parts)


def main():
    try:
        sys.stdin.read()
    except Exception:
        pass

    if _recently_ran():
        sys.exit(0)
    _touch_marker()

    lines = []
    try:
        # Independent git probes: parallel (was serial); map() keeps order.
        with ThreadPoolExecutor(max_workers=8) as pool:
            lines = [r for r in pool.map(_check_repo, _derive_repo_paths()) if r]
    except Exception as e:
        print(f"uncommitted_work_alert scan error: {type(e).__name__}: {e}", file=sys.stderr)
        sys.exit(0)

    if not lines:
        sys.exit(0)

    msg = "UNCOMMITTED WORK across work repos at session end:\n" + "\n".join(lines)
    print(json.dumps({"systemMessage": msg}), flush=True)
    sys.exit(0)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(f"uncommitted_work_alert error: {type(e).__name__}: {e}", file=sys.stderr)
        sys.exit(0)
