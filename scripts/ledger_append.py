#!/usr/bin/env python3
"""ledger_append.py - an agent closes its loop.

Phase 1 of the closed-loop lifecycle (docs/closed-loop-lifecycle-design.md §3/§4).
Phase B of the Report lifecycle (docs/agent-lifecycle-report-design.md §3, §7,
t-134/t-295): the SAME final command now also writes the durable, goal-linked
Report FIRST, then the ledger close - see "Ordering rule" below.

This is the ONE permitted command a dispatched agent runs as its FINAL action to
emit its completion claim into the append-only ledger (and, when report args
are given, a durable Report). It exists because:

  - the Write tool cannot append (it overwrites), and
  - a bare shell redirect (`echo … >> file`) trips a permission prompt in a
    non-interactive dispatched pane, which hangs = a silently missed close -
    the exact failure class this whole project kills.

So agents get one explicit, allow-listed command (see cockpit/config/agent-permissions.json)
that does line-atomic appends. It only EMITS claims; the reconciler
(reconcile_loops.py) is the sole writer to the kanban, and the cockpit reaper
is the sole writer that kills a session.

Usage (agent's final step, ledger only - unchanged, still supported):
    python3 $ATLAS_HOME/scripts/ledger_append.py \
        --task t-127 --status done --summary "shipped X; build green"

Usage (agent's final step, WITH a Report - the new t-295 default):
    python3 $ATLAS_HOME/scripts/ledger_append.py \
        --task t-127 --status done --summary "shipped X; build green" \
        --goal "Ship the X endpoint with tests" \
        --title "Shipped the X endpoint" --category build \
        --points "Added route" --points "Added tests, 12 passing" \
        --body "Full writeup..."

  --status   one of: done | failed | blocked
  --agent      optional; defaults to $CLAUDE_AGENT_NAME / $AGENT / "unknown"
  --path     optional; "agent" (Task subagent, default) or "tmux"
  --session  optional; the tmux session name, when known

Report args (all optional as a GROUP; giving --title switches this run into
report-writing mode, and then --category and --goal become required - a
Report with no goal or no category is a data-quality regression we refuse to
write, per the goal-linked-report rule, docs/agent-lifecycle-report-design.md
+ memory project-atlas-agent-kit-agent-escalation-and-reports):
  --title       the report headline (distinct from the task title)
  --goal        the goal this agent was dispatched against - the report is
                written AGAINST this; also what turns Reports into a track
                record (see cockpit/lib/reports.ts `Report.goal`)
  --category    one of: design | review | research | build | postmortem | finding | system
  --kind        one of: markdown | log | json | text (default: markdown)
  --project     optional project key (e.g. "atlas-agent-kit")
  --excerpt     optional; falls back to --summary when omitted
  --points      repeatable AND/OR comma-separated; each --points value may
                itself contain commas ("shipped X, added tests" -> two points)
  --body        inline body text; auto-spills to a bodyPath file if it would
                exceed the 4 KB inline cap (never rejected for being too long)
  --body-file   repo-relative path to a file-backed body (large reports,
                design docs); mutually exclusive with --body

Ordering rule (non-negotiable, design §3): the Report line is appended to
data/reports.jsonl BEFORE the ledger close line. A tmux pane can die the
instant the ledger close triggers the reaper's guarded kill, so the durable
artifact must land first, every time.

Prints the JSON line(s) written to stdout - the report line first (if any),
then the ledger line. Exit 0 on success, 2 on bad args, 1 on I/O failure.
"""

import argparse
import json
import os
_ATLAS_HOME = os.environ.get("ATLAS_HOME") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import sys
import time
import uuid
from datetime import datetime, timezone

HOME = os.environ.get("HOME", os.path.expanduser("~"))
ATLAS_HOME = _ATLAS_HOME
LEDGER_PATH = os.path.join(ATLAS_HOME, "logs", "dispatch_ledger.jsonl")
REPORTS_PATH = os.path.join(ATLAS_HOME, "data", "reports.jsonl")
REPORT_BODY_DIR = os.path.join(ATLAS_HOME, "data", "report_bodies")

VALID_STATUS = {"done", "failed", "blocked"}

# Mirrors cockpit/lib/reports.ts exactly (CATEGORIES / KINDS / body cap) -
# keep these three in lockstep with that file; it is the read-side source of
# truth and the schema owner (design §2).
REPORT_CATEGORIES = {"design", "review", "research", "build", "postmortem", "finding", "system"}
REPORT_KINDS = {"markdown", "log", "json", "text"}
REPORT_BODY_CAP_BYTES = 4096


def new_report_id() -> str:
    """Mirrors cockpit/lib/reports.ts newReportId(): r-<ms>-<rand>."""
    return f"r-{int(time.time() * 1000)}-{uuid.uuid4().hex[:6]}"


def _split_points(raw_values):
    """--points is repeatable AND comma-separated within a single value."""
    points = []
    for raw in raw_values:
        for part in raw.split(","):
            part = part.strip()
            if part:
                points.append(part)
    return points


def _report_invalid_reason(rec: dict):
    """Mirror of reports.ts `invalidReason` - the write side must reject
    exactly what the read side would reject, so a bad record here can never
    silently land (readReports would just skip it later; better to refuse
    the write up front). Returns None when valid, else a short reason."""
    if not isinstance(rec, dict):
        return "not an object"
    if not rec.get("id"):
        return "missing id"
    if not rec.get("agent"):
        return "missing agent"
    if not rec.get("title"):
        return "missing title"
    if rec.get("category") not in REPORT_CATEGORIES:
        return f"invalid category {rec.get('category')!r}"
    if rec.get("kind") not in REPORT_KINDS:
        return f"invalid kind {rec.get('kind')!r}"
    if rec.get("status") not in (VALID_STATUS | {"system"}):
        return f"invalid status {rec.get('status')!r}"
    if not isinstance(rec.get("date"), str) or not rec.get("date"):
        return "missing date"
    if not isinstance(rec.get("excerpt"), str):
        return "missing excerpt"
    if "body" in rec and "bodyPath" in rec:
        return "body and bodyPath are mutually exclusive"
    if "body" in rec:
        if not isinstance(rec["body"], str):
            return "body must be a string"
        if len(rec["body"].encode("utf-8")) >= REPORT_BODY_CAP_BYTES:
            return f"inline body exceeds {REPORT_BODY_CAP_BYTES} byte cap; use bodyPath instead"
    return None


def _spill_body_if_needed(body: str, report_id: str):
    """If `body` would exceed the inline cap, write it to a file under
    data/report_bodies/ and return (None, bodyPath) instead of (body, None).
    Never rejects a report for being too long - it just moves the content
    off the hot JSONL line (design §7: "large inline content auto-spills to
    a file under the cap")."""
    if len(body.encode("utf-8")) < REPORT_BODY_CAP_BYTES:
        return body, None
    os.makedirs(REPORT_BODY_DIR, exist_ok=True)
    rel_path = os.path.join("data", "report_bodies", f"{report_id}.md")
    abs_path = os.path.join(ATLAS_HOME, rel_path)
    with open(abs_path, "w", encoding="utf-8") as fh:
        fh.write(body)
    sys.stderr.write(
        f"ledger_append: --body exceeded {REPORT_BODY_CAP_BYTES} bytes; spilled to {rel_path}\n"
    )
    return None, rel_path


def _append_jsonl(path: str, line: str) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a", encoding="utf-8") as fh:
        fh.write(line + "\n")


def main() -> int:
    ap = argparse.ArgumentParser(description="Append a completion record to the dispatch ledger, "
                                              "and - when report args are given - a Report first.")
    ap.add_argument("--task", required=True, help="taskId being closed, e.g. t-127")
    ap.add_argument("--status", required=True, help="done | failed | blocked")
    ap.add_argument("--summary", default="", help="one-line summary of the outcome")
    ap.add_argument("--agent", default=None, help="agent id (defaults to env)")
    ap.add_argument("--path", default="agent", choices=["agent", "tmux"])
    ap.add_argument("--session", default=None, help="tmux session name, if known")
    ap.add_argument("--dispatch-id", default=None, help="dispatchId to close, if known")

    # Report args (t-295 / Phase B). Giving --title turns on report-writing mode.
    ap.add_argument("--title", default=None, help="report headline; presence enables report-writing")
    ap.add_argument("--goal", default=None, help="the goal this dispatch was given (goal-linked report)")
    ap.add_argument("--category", default=None,
                    help="design|review|research|build|postmortem|finding|system")
    ap.add_argument("--kind", default="markdown", choices=sorted(REPORT_KINDS))
    ap.add_argument("--project", default=None, help="project key, e.g. atlas-agent-kit")
    ap.add_argument("--excerpt", default=None, help="falls back to --summary when omitted")
    ap.add_argument("--points", action="append", default=[],
                    help="repeatable and/or comma-separated bullet points")
    ap.add_argument("--body", default=None, help="inline report body (auto-spills if too large)")
    ap.add_argument("--body-file", default=None, help="repo-relative path to a file-backed body")
    args = ap.parse_args()

    status = args.status.strip().lower()
    if status not in VALID_STATUS:
        sys.stderr.write(f"ledger_append: --status must be one of {sorted(VALID_STATUS)}\n")
        return 2

    task = args.task.strip()
    if not task.startswith("t-"):
        sys.stderr.write("ledger_append: --task must look like t-<id>\n")
        return 2

    agent = (args.agent or os.environ.get("CLAUDE_AGENT_NAME") or os.environ.get("AGENT") or "unknown").lower()
    dispatch_id = args.dispatch_id or f"d-{int(time.time() * 1000)}"
    ts = datetime.now(timezone.utc).isoformat()

    writing_report = args.title is not None
    if writing_report:
        if not args.category:
            sys.stderr.write("ledger_append: --title given but --category is missing "
                              "(a Report always declares WHAT kind of work it was)\n")
            return 2
        if not args.goal:
            sys.stderr.write("ledger_append: --title given but --goal is missing "
                              "(every Report is goal-linked - see docs/agent-lifecycle-report-design.md; "
                              "pass the goal Atlas gave you on dispatch)\n")
            return 2
        if args.body is not None and args.body_file is not None:
            sys.stderr.write("ledger_append: --body and --body-file are mutually exclusive\n")
            return 2

        report_id = new_report_id()
        body, body_path = None, None
        if args.body_file is not None:
            body_path = args.body_file
        elif args.body is not None:
            body, body_path = _spill_body_if_needed(args.body, report_id)

        points = _split_points(args.points)
        excerpt = args.excerpt if args.excerpt is not None else (args.summary or "").strip()[:280]

        report_rec = {
            "id": report_id,
            "taskId": task,
            "dispatchId": dispatch_id,
            "agent": agent,
            "title": args.title.strip(),
            "category": args.category.strip().lower(),
            "kind": args.kind,
            "status": status,
            "date": ts,
            "excerpt": excerpt,
            "goal": args.goal.strip(),
        }
        if args.project:
            report_rec["project"] = args.project
        if points:
            report_rec["points"] = points
        if body is not None:
            report_rec["body"] = body
        if body_path is not None:
            report_rec["bodyPath"] = body_path

        reason = _report_invalid_reason(report_rec)
        if reason:
            sys.stderr.write(f"ledger_append: refusing to write invalid report ({reason})\n")
            return 2

        report_line = json.dumps(report_rec)
        try:
            # Report FIRST - design §3 ordering rule, non-negotiable.
            _append_jsonl(REPORTS_PATH, report_line)
        except OSError as exc:
            sys.stderr.write(f"ledger_append: could not write report: {exc}\n")
            return 1
        print(report_line)

    ledger_rec = {
        "dispatchId": dispatch_id,
        "taskId": task,
        "agent": agent,
        "path": args.path,
        "session": args.session or "",
        "status": status,
        "ts": ts,
        "summary": (args.summary or "").strip()[:280],
    }

    ledger_line = json.dumps(ledger_rec)
    try:
        # Ledger close SECOND - this is what triggers the board flip + reap.
        _append_jsonl(LEDGER_PATH, ledger_line)
    except OSError as exc:
        sys.stderr.write(f"ledger_append: could not write ledger: {exc}\n")
        return 1

    print(ledger_line)
    return 0


if __name__ == "__main__":
    sys.exit(main())
