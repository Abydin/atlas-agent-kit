#!/usr/bin/env python3
"""
learn - Slice 5 self-learning loop.

Closes the loop: an agent finishes a task → distill a reusable LESSON → append it to
that agent's skills/ playbook → the agent is a little better next time. Distillation runs
on a LOCAL FREE model (Ollama qwen3:8b, $0) - it's summarization, never Claude.
Idempotent: each subagent transcript is processed once (tracked in learn_state.json).

Run:        python3 $ATLAS_HOME/scripts/learn.py [max]
Source:     ~/.claude/projects/<proj>/<session>/subagents/agent-<id>.jsonl (+ .meta.json)
Writes:     $ATLAS_HOME/agents/<agent>/skills/learned.md
"""
import os
_ATLAS_HOME = os.environ.get("ATLAS_HOME") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import sys
import glob
import json
import datetime

sys.path.insert(0, os.path.join(_ATLAS_HOME, "facade"))
import free_model  # noqa: E402  - OpenRouter-primary / Ollama-fallback, $0

PROJECTS = os.path.expanduser(os.environ.get("CLAUDE_PROJECTS_DIR", "~/.claude/projects"))
AGENTS = os.path.join(_ATLAS_HOME, "agents")
STATE = os.path.join(_ATLAS_HOME, "logs", "learn_state.json")

KNOWN_AGENTS = {
    "atlas", "hephaestus", "athena", "hermes", "mnemosyne", "asclepius", "calliope",
    "apollo", "aphrodite", "ares", "hestia", "pheme", "plutus", "auxesis", "phobos",
}


def load_state():
    try:
        return json.load(open(STATE))
    except Exception:
        return {}


def save_state(s):
    os.makedirs(os.path.dirname(STATE), exist_ok=True)
    json.dump(s, open(STATE, "w"), indent=2)


def extract(jsonl):
    """Pull the tools used + the agent's final report text from a subagent transcript."""
    tools, last_text = [], ""
    try:
        raw = open(jsonl, encoding="utf-8", errors="ignore").read()
    except OSError:
        return tools, last_text
    for line in raw.split("\n"):
        if not line.strip():
            continue
        try:
            d = json.loads(line)
        except Exception:
            continue
        msg = d.get("message", {})
        c = msg.get("content") if isinstance(msg, dict) else None
        if isinstance(c, list):
            for b in c:
                if not isinstance(b, dict):
                    continue
                if b.get("type") == "tool_use":
                    tools.append(b.get("name", "?"))
                elif b.get("type") == "text" and b.get("text", "").strip():
                    last_text = b["text"].strip()
    return tools, last_text


def distill(agent, task, tools, result):
    toolsum = ", ".join(f"{t}×{tools.count(t)}" for t in sorted(set(tools))) or "none"
    prompt = (
        f"You are {agent.title()}, a specialist agent. You just finished a task. Distill ONE "
        f"reusable lesson for your future self - a tight, concrete pattern, gotcha, or checklist "
        f"item specific to THIS work (not generic advice). 1-3 sentences, markdown, no preamble.\n\n"
        f"TASK: {task}\n"
        f"TOOLS USED: {toolsum}\n"
        f"YOUR FINAL REPORT (excerpt): {result[:900]}\n\n"
        f"The lesson (start with a dash):"
    )
    try:
        out, src = free_model.call(prompt, max_tokens=300)
    except Exception as e:  # noqa: BLE001
        return f"- (distill failed: {e})", "none"
    out = out.strip()
    if out and not out.startswith("-"):
        out = "- " + out
    return out, src


def _scaffold(agent):
    """Bootstrap a brand-new learned.md with all sections per agents/SKILL-FORMAT.md, so the
    insertion logic below always has a Recent raw lessons landing zone."""
    name = agent.title()
    return (
        f"# {name} - learned skills\n\n"
        f"> Distilled patterns from task completion cycles. Task-dated raw entries archived "
        f"to Recent raw lessons (undigested) section.\n\n\n"
        f"## Distilled skills\n\n"
        f"None distilled yet.\n\n\n"
        f"## Recent raw lessons (undigested)\n\n"
        f"(This section is a holding area for new task-dated entries appended by the Slice-5 "
        f"learning loop. Mnemosyne periodically folds these into \"Distilled skills\" above. "
        f"If you completed a task and want to add its lesson here immediately, use the format "
        f"`## YYYY-MM-DD · Task name` followed by the lesson line, at the top of this "
        f"section.)\n\n"
        f"---\n\n"
        f"## PLAYBOOK - {name}: (stub, not yet written)\n\n"
        f"```\n"
        f"No playbook written yet for {agent}. Add one via the agent-builder or manually, per "
        f"agents/SKILL-FORMAT.md.\n"
        f"```\n"
    )


def append_skill(agent, task, lesson):
    sdir = os.path.join(AGENTS, agent, "skills")
    os.makedirs(sdir, exist_ok=True)
    path = os.path.join(sdir, "learned.md")
    if not os.path.exists(path):
        with open(path, "w") as f:
            f.write(_scaffold(agent))
    today = datetime.date.today().isoformat()
    with open(path) as f:
        body = f.read()
    entry = f"## {today} · {task[:80]}\n{lesson}\n\n"
    lines = body.splitlines(keepends=True)

    recent_idx = None
    for i, ln in enumerate(lines):
        if ln.startswith("## Recent raw lessons"):
            recent_idx = i
            break

    if recent_idx is not None:
        # Insert directly under the "Recent raw lessons (undigested)" heading, below its
        # explanatory comment line (if present).
        insert_at = recent_idx + 1
        for j in range(recent_idx + 1, len(lines)):
            stripped = lines[j].strip()
            if stripped.startswith("("):
                insert_at = j + 1
                break
            if stripped.startswith("## ") or stripped == "---":
                # no comment line before the next heading/separator - land right before it
                insert_at = j
                break
        lines.insert(insert_at, "\n" + entry)
    else:
        # Fall back to the old behavior for files without the section header: insert right
        # after the blockquote intro line.
        insert_at = 0
        for i, ln in enumerate(lines):
            if ln.startswith(">"):
                insert_at = i + 1
                break
        lines.insert(insert_at, "\n" + entry)

    with open(path, "w") as f:
        f.write("".join(lines))


def main():
    cap = int(sys.argv[1]) if len(sys.argv) > 1 else 10
    state = load_state()
    # OLDEST-unprocessed-first (t-225, Asclepius root cause): this loop is the ONLY
    # distillation trigger there is (called once/day from morning_brief.sh, cap-limited -
    # nothing wires it to per-task/dispatch completion). With `reverse=True` (newest-first)
    # any day where new completions >= cap starves the entire backlog forever - a busy agent
    # (hephaestus/athena) keeps producing fresher metas than the cap, so an older
    # never-processed entry for a quieter agent (hestia, aphrodite, phobos, calliope, apollo)
    # never reaches the front of the queue. Verified: 188 eligible metas sat unprocessed,
    # oldest from 2026-06-22, while several agents' learned.md still read "None distilled
    # yet" - not because they had no completions, but because they never got a turn.
    # FIFO drains the backlog instead of starving it.
    metas = sorted(glob.glob(os.path.join(PROJECTS, "*", "*", "subagents", "agent-*.meta.json")),
                   key=os.path.getmtime)
    learned = 0
    for mp in metas:
        if learned >= cap:
            break
        aid = os.path.basename(mp).replace(".meta.json", "").replace("agent-", "")
        if aid in state:
            continue
        try:
            meta = json.load(open(mp))
        except Exception:
            continue
        agent = (meta.get("agentType") or "").lower()
        task = meta.get("description") or ""
        if agent not in KNOWN_AGENTS or not task:
            continue
        tools, result = extract(mp.replace(".meta.json", ".jsonl"))
        if not result:
            continue
        lesson, src = distill(agent, task, tools, result)
        append_skill(agent, task, lesson)
        state[aid] = {"agent": agent, "task": task[:100], "via": src,
                      "ts": datetime.datetime.now().isoformat(timespec="seconds")}
        learned += 1
        print(f"  {agent:12} [{src}] learned ← {task[:46]}")
    save_state(state)
    print(f"learn: {learned} new lesson(s) distilled ($0, primary={free_model.primary()})")


if __name__ == "__main__":
    sys.exit(main())
