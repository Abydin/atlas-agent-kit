#!/usr/bin/env python3
"""Stop hook (memory audit 2026-09-03, ENFORCE #8): surface temporary clones
left behind at session end. Incident: 523 MB across ~/tmp, scratchpad dirs,
and staging areas, with three repos cloned twice, discovered only when the
disk pressure was already a problem.

Rule enforced: "delete clones when done" (feedback-delete-clones-when-done).

Mechanism: scan a fixed list of scratch locations for directories that are
git working copies (contain a `.git` entry), sum their on-disk size, and
surface a systemMessage if the total exceeds CLONE_CLEANUP_THRESHOLD_MB
(default 100 MB, matching the audit's own spec). Guard, not a wall · this is
a Stop hook, it can only inform, never block the turn from ending.

Scope deliberately narrow: only locations this agent's own workflows write
into (scratchpad dirs, ~/tmp, /tmp clone staging). It does NOT scan the
user's real project directories (~/Documents/Code, $ATLAS_HOME itself, etc.) ·
a repo living there is not a "leftover clone", it's a project.

Contract: Stop hooks receive session info on stdin (session_id, transcript
path). This hook does not need to parse it · it only reads the filesystem.
Fails soft (silent exit 0) on any error, never blocks Stop.
"""
import json
import os
import subprocess
import sys

THRESHOLD_MB = float(os.environ.get("CLONE_CLEANUP_THRESHOLD_MB", "100"))
HOME = os.path.expanduser("~")

# Fixed scratch locations. /private/tmp and /tmp are the same tree on macOS
# (symlinked), so we scan /private/tmp once and treat it as canonical.
SCAN_ROOTS = [
    os.path.join(HOME, "tmp"),
    "/private/tmp",
]


def _du_kb(path):
    """Disk usage in KB via `du -sk`, the same tool a human would run to
    check before cleaning up. Returns None on failure."""
    try:
        out = subprocess.run(
            ["du", "-sk", path], capture_output=True, text=True, timeout=10
        )
        if out.returncode != 0:
            return None
        return int(out.stdout.split()[0])
    except Exception:
        return None


def _find_git_clones(root, max_depth=6):
    """Walk `root` (bounded depth) and yield directories that are git
    working copies (contain a .git entry, dir or file · file for worktrees).
    Skips into a match without descending further (a clone's own .git dir
    doesn't need separate accounting)."""
    if not os.path.isdir(root):
        return
    root_depth = root.rstrip("/").count("/")
    for dirpath, dirnames, filenames in os.walk(root):
        depth = dirpath.rstrip("/").count("/") - root_depth
        if depth >= max_depth:
            dirnames[:] = []
            continue
        if ".git" in dirnames or ".git" in filenames:
            yield dirpath
            dirnames[:] = []  # don't descend into a found clone
            continue
        # Skip huge irrelevant subtrees defensively.
        dirnames[:] = [d for d in dirnames if d not in (
            "node_modules", ".venv", "venv", "__pycache__", ".Trash",
        )]


def main():
    try:
        # Drain stdin without depending on its shape.
        sys.stdin.read()
    except Exception:
        pass

    found = []  # (path, size_kb)
    seen = set()
    try:
        for root in SCAN_ROOTS:
            for clone_path in _find_git_clones(root):
                real = os.path.realpath(clone_path)
                if real in seen:
                    continue
                seen.add(real)
                kb = _du_kb(clone_path)
                if kb is not None:
                    found.append((clone_path, kb))
    except Exception as e:
        print(f"clone_cleanup_gate scan error: {type(e).__name__}: {e}", file=sys.stderr)
        sys.exit(0)

    total_mb = sum(kb for _, kb in found) / 1024.0
    if total_mb < THRESHOLD_MB or not found:
        sys.exit(0)

    found.sort(key=lambda t: -t[1])
    lines = [f"  {kb/1024:.0f} MB  {p}" for p, kb in found[:10]]
    more = len(found) - 10
    if more > 0:
        lines.append(f"  (+{more} more)")

    msg = (
        f"CLONE CLEANUP: {total_mb:.0f} MB of temporary clones left in "
        f"scratch locations (threshold {THRESHOLD_MB:.0f} MB):\n"
        + "\n".join(lines)
        + "\ndelete-clones-when-done: rm -rf these before next session."
    )
    print(json.dumps({"systemMessage": msg}), flush=True)
    sys.exit(0)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(f"clone_cleanup_gate error: {type(e).__name__}: {e}", file=sys.stderr)
        sys.exit(0)
