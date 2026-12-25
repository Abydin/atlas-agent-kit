# Pantheon rulings log

> Mnemosyne appends here whenever Atlas rules on an agent conflict. Each ruling is precedent - Atlas checks this log before arbitrating a similar dispute, so judgment gets faster/more consistent over time.

Format per entry:

```
## <date> · <task_id> · <short title>
- Conflict: <which agents, what they disagreed on>
- Positions: <agent A's case> | <agent B's case>
- Ruling: <the path Atlas chose>
- Why: <the reasoning - evidence, preference, goal that decided it>
- Escalated: <no | yes → the user's decision>
```

---

## 2026-06-12 · pantheon-conflict-001 · cmd_pantheon: warn on malformed roster row?
- Conflict: Athena vs Hephaestus - should `cmd_pantheon` stay silent on a malformed/skipped roster row, or emit a stderr warning?
- Positions: **No genuine clash - blind advocacy (isolated) → both independently chose WARN.** Both cited the same evidence: stderr already idiomatic (`atlas.py:111`), keeps stdout clean, silent data-loss on the source-of-truth roster is the worst class of bug.
- Ruling: **WARN** (to stderr, scoped to genuine data rows). Implemented + verified (guards reordered so header/separator don't misfire; valid file = 0 warnings; 7-col row warns + renders the rest).
- Why: genuine consensus; cheap, idiomatic, surfaces typos. Atlas ratified.
- Escalated: no (internal `$ATLAS_HOME` tooling, non-consequential).

## 2026-06-12 · pantheon-conflict-002 · roster source-of-truth: table vs frontmatter?
- Conflict: Athena vs Hephaestus - keep the PANTHEON.md table as roster source-of-truth (accept duplication), or invert to per-agent AGENT.md frontmatter as single source?
- Positions: **No genuine clash - blind advocacy (isolated) → both independently chose KEEP THE TABLE + add a drift-check.** Both reasoned: the table is the only *total* source (covers all 10 agents incl. the 5 with no AGENT.md); inverting needs a stdlib YAML parser + a 2nd mechanism for the agent-less rows = more moving parts in a terse stdlib CLI; drift is a *validation* problem, not a structural one.
- Ruling: **Keep the table canonical. Frontmatter is the agent's local identity card, NOT a source of truth. Build a drift-check guard** (asserts the 5 active agents' frontmatter role/color/voice/status match their table row). Hephaestus flagged drift ALREADY exists ("CORE" vs "core" etc.) - the guard is now a real follow-up task.
- Why: genuine consensus on evidence; single-source is the expensive way to enforce the invariant here. Atlas ratified.
- Escalated: no.

> Note: the *arbitration-of-a-clash* path (Atlas picking a side, escalation gates) is still unexercised - two blind rounds both produced genuine consensus. Factual eng questions converge; a real deadlock needs a values/taste tradeoff.
