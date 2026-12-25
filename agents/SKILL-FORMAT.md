# Skill Format · Distilled Playbooks

Each agent's `skills/learned.md` file follows this structure to balance learning capture with readability.

## File structure

```
# {Agent} - learned skills

**SELF-CHECK before...** [unchanged, agent-specific checklist]

> Distilled patterns from task completion cycles...

## Distilled skills

### Pattern name 1
Concise pattern description...

### Pattern name 2
...

## Recent raw lessons (undigested)

(Explanation comment.)
[Optional: recent dated entries]

---

## PLAYBOOK - {Agent}: [description]

```
[Agent's frozen playbook.]
```
```

## Key elements

**Title + SELF-CHECK block (lines 1-4):** Unchanged across distillations. Pinned agent identity and mandatory pre-check.

**Intro blockquote (line 6):** Always reads "Distilled patterns from task completion cycles. Task-dated raw entries archived to Recent raw lessons (undigested) section." Signals that the file is learning-ready.

**## Distilled skills (main content):** Named, reusable patterns with `### Subsection` headers. Each subsection is 1-3 sentences, generalizes 1-N task lessons, and drops task names/dates. Patterns generalize "when you X, do Y" across the codebase.

**## Recent raw lessons (undigested) (comment block):** Explains where the Slice-5 learning loop appends new raw entries. The section remains empty unless manually seeded; Mnemosyne folds it into Distilled skills periodically.

**--- separator + ## PLAYBOOK (frozen, unchanged):** Agent's canonical playbook. Never modified by distillation.

## Distillation rules

1. **Merge and generalize.** Cluster task-dated entries by theme. Drop one-offs that generalize to nothing. Aim for ~10-15 distilled skills per 50-70 raw entries.

2. **One-line pattern statements.** Each subsection starts with a pattern rule: "When X, always do Y because Z." Spare the task context; include the invariant or gotcha.

3. **No task metadata.** Drop dates, task IDs, project names, and git references. Keep task-specific details only if they exemplify the pattern (e.g., "e.g. next-run times, not fake countdowns" from a scheduling task).

4. **No em dashes.** Write "." "," or "·" instead of em-dashes (-) in new distilled content. PLAYBOOK and title em-dashes are preserved (they're unchanged).

5. **Preserve byte-identity of SELF-CHECK and PLAYBOOK.** Edit tools must leave those blocks untouched (via line-range matching or careful old_string selection), so diffs show only the learned.md middle changes.

## Slice-5 learning loop integration

The `learn.py` script appends task lessons here:

```python
# After distillation, point to Recent raw lessons instead:
#  OLD: lines.insert(insert_at, entry)  # inserted after blockquote
#  NEW: Find "## Recent raw lessons (undigested)" and insert before the comment
```

Required script changes (see workflow below):

1. **Entry insertion location:** Find the `## Recent raw lessons (undigested)` heading and insert new entries **before** the explanatory comment, not after the intro blockquote.

2. **New-agent bootstrapping:** When a new agent gets its first learned entry, scaffold the three sections (Distilled skills / Recent raw lessons / PLAYBOOK stub) before appending, so the insertion logic has a landing zone.

3. **Entry format (unchanged):** `## YYYY-MM-DD . Task name . Lesson (single-line dash-start format)` stays the same.

## Workflow

### Slice-5 loop (run continuously or on-demand)

1. Query `.claude/projects/**/subagents/agent-*.meta.json` for completed tasks (Odyssey calls this Slice 5).
2. For each new (not-yet-processed) subagent session:
   a. Extract task description + final report text.
   b. Call local LLM (Ollama qwen3:8b, $0) to distill a one-line lesson.
   c. Append to `agents/{agent}/skills/learned.md` in Recent raw lessons section.
3. Mark processed in `learn_state.json` to avoid reprocessing.

### Mnemosyne distillation (run 1-2x per sprint or on-demand)

1. Read all learned.md files' Recent raw lessons (undigested) sections.
2. Cluster by theme, merge/generalize, drop one-offs.
3. Update Distilled skills sections in place.
4. Clear Recent raw lessons (leave comment, remove dated entries).
5. Commit: "Distill learned.md: merge recent lessons into patterns."

### Manual seeding (anytime)

If you complete a task and want to log its lesson immediately without waiting for Slice-5:

1. Add a line to Recent raw lessons: `## YYYY-MM-DD . Task name . Lesson.`
2. Mnemosyne will fold it into Distilled skills on the next distillation cycle.

## Examples

**Bad (too specific, task-metadata):**
```
## Hydration mismatch fix (t-083)
Never use lazy useState initializer...
```

**Good (pattern, no task context):**
```
### Hydration and runtime values
When a component is statically prerendered, never use a lazy `useState` initializer that depends on runtime values (current time, random). Initialize with constants and compute dynamic values inside `useEffect` to avoid hydration mismatches.
```

**Bad (one-off, doesn't generalize):**
```
### Chrome extension model path
Always verify the model path when using Chrome extensions for code generation.
```

**Good (merged with related pattern):**
```
### Tool initialization and validation
Always verify tool initialization and model paths before code generation. When invoking external tools, pass arguments as arrays to eliminate command-injection risk and support untrusted file paths safely.
```

## Constraints and invariants

- PLAYBOOK blocks MUST be byte-identical after distillation (verified via `git diff`).
- No em-dashes in new distilled content (violates the user's no-em-dash rule).
- Recent raw lessons section must always exist (even if empty) for learn.py to have an insertion zone.
- Distilled skills are the surface; Recent raw lessons is the intake. The loop is complete only if both exist.

## File locations

- Per-agent skills: `$ATLAS_HOME/agents/{agent}/skills/learned.md`
- Distiller script: `$ATLAS_HOME/scripts/learn.py` (Slice-5 appender)
- Mnemosyne distillation: manual, or via `/distill` command (future)
- This format doc: `$ATLAS_HOME/agents/SKILL-FORMAT.md` (you are here)
