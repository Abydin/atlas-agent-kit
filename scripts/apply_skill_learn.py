#!/usr/bin/env python3
"""
apply_skill_learn.py - apply machinery for APPROVED skill.learn.append intents.
=================================================================================
Executes ops shaped exactly like retro.py's skill-lesson proposal spec,
AFTER the user has approved each one by hand. Mirrors apply_distill.py's
contract: never call apply_op() on an unapproved proposal (the gate lives
in the approvals rail, not here), fail-closed on anything unexpected,
idempotent on re-apply.

    op: {op: "APPEND", agent, task, taskId, dispatchId, lesson, date}

Appends one dated entry to agents/<agent>/skills/learned.md's
"## Recent raw lessons (undigested)" section - the SAME landing zone
scripts/learn.py's daily cron writes to today, just reached through the
gate instead of straight to canon. Idempotent on dispatchId: a
`<!-- retro:<dispatchId> -->` marker guards a re-applied approval from
duplicating the entry.

SAFETY / test seam: set RETRO_AGENTS_DIR to redirect every write under a
different agents/ root (e.g. a tmpdir). Tests MUST set this - never run
apply_op() against real agents/<agent>/skills/learned.md in a test.
"""
import datetime
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import learn  # noqa: E402 - reuse _scaffold() ONLY; never call its distill()/append_skill() here

AGENTS = learn.KNOWN_AGENTS


def _agents_dir():
    """Resolved fresh on every call so a test-scoped RETRO_AGENTS_DIR set
    right before apply_op() is always honored (no stale caching)."""
    return os.environ.get("RETRO_AGENTS_DIR") or learn.AGENTS


def _marker(dispatch_id):
    return f"<!-- retro:{dispatch_id} -->" if dispatch_id else ""


def apply_append(op):
    agent = (op.get("agent") or "").lower()
    if agent not in AGENTS:
        return {"status": "refused-unknown-agent", "path": None}
    lesson = (op.get("lesson") or "").strip()
    if not lesson:
        return {"status": "refused-empty-lesson", "path": None}

    sdir = os.path.join(_agents_dir(), agent, "skills")
    os.makedirs(sdir, exist_ok=True)
    path = os.path.join(sdir, "learned.md")
    if not os.path.exists(path):
        with open(path, "w", encoding="utf-8") as f:
            f.write(learn._scaffold(agent))

    with open(path, encoding="utf-8") as f:
        body = f.read()

    marker = _marker(op.get("dispatchId"))
    if marker and marker in body:
        return {"status": "noop-idempotent", "path": path}

    date = op.get("date") or datetime.date.today().isoformat()
    task = (op.get("task") or "")[:80]
    heading = f"## {date} · {task}\n"
    entry = f"{heading}{marker + chr(10) if marker else ''}{lesson}\n\n"

    lines = body.splitlines(keepends=True)
    recent_idx = None
    for i, ln in enumerate(lines):
        if ln.startswith("## Recent raw lessons"):
            recent_idx = i
            break

    if recent_idx is not None:
        # Insert directly under the heading, below its explanatory comment
        # line (if present) - mirrors learn.py's append_skill() exactly.
        insert_at = recent_idx + 1
        for j in range(recent_idx + 1, len(lines)):
            stripped = lines[j].strip()
            if stripped.startswith("("):
                insert_at = j + 1
                break
            if stripped.startswith("## ") or stripped == "---":
                insert_at = j
                break
        lines.insert(insert_at, "\n" + entry)
    else:
        insert_at = 0
        for i, ln in enumerate(lines):
            if ln.startswith(">"):
                insert_at = i + 1
                break
        lines.insert(insert_at, "\n" + entry)

    with open(path, "w", encoding="utf-8") as f:
        f.write("".join(lines))
    return {"status": "added", "path": path}


def apply_op(op):
    kind = op.get("op")
    if kind == "APPEND":
        return apply_append(op)
    raise ValueError(f"unknown op kind: {kind!r}")


def apply_all(ops):
    return [apply_op(op) for op in ops]


def main():
    """CLI: apply_skill_learn.py <approved_ops.json>  (reads stdin if no path)."""
    path = sys.argv[1] if len(sys.argv) > 1 else None
    raw = open(path, encoding="utf-8").read() if path else sys.stdin.read()
    ops = json.loads(raw)
    results = apply_all(ops)
    for op, result in zip(ops, results):
        print(f"[{result['status']}] {op.get('agent')} -> {result.get('path')}")


if __name__ == "__main__":
    main()
