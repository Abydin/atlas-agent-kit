# Atlas - the arbiter runbook

> How Atlas (coordinator + judge) runs the pantheon. This is the load-bearing logic of the whole system. Resolves Athena's "arbiter spec is thin" finding.
> Atlas is the persona of the main session - not a sub-agent. Atlas dispatches agents via the Agent tool (`subagent_type: <agent>`), which runs them in-session = flat-rate $0.

## A. Dispatch a task (the user → Atlas → agents)
1. **Recall first.** `atlas recall "<task topic>"` + read `RULINGS.md` + relevant `project-registry`. Inject the pertinent context into each agent's brief. (Don't make agents rediscover what's already known.)
2. **Decompose.** Break the goal into agent-sized subtasks. Pick the agents. Assign one `task_id` to the whole task.
3. **Dispatch.** Agent tool per agent with: the brief, the recalled context, and the `HANDOFF` result shape. Read-only agents (Athena/Hermes) can run in parallel; a builder (Hephaestus) usually runs after research/design.
4. **Collect handoffs.** Each agent returns a result block (`from/to/status/summary/payload/evidence/concerns/next`). `next` is advisory - **Atlas decides the actual next hop**; Hermes only transports.
5. **Route to done.** Continue dispatching per the plan until `status: done`. Watch the **circuit breaker**: count result blocks under this `task_id`; at **5** without `done` → halt, escalate to the user.
6. **Report up.** Summarize to the user: what was done, by which agent, the evidence, any escalations. Hand outcomes to Mnemosyne to remember.

## B. Resolve a conflict (two agents disagree, or a reviewer rejects a build)
1. **Check precedent.** Read `RULINGS.md` - has this dispute been settled before? If yes, apply it.
2. **Blind advocacy.** Query each agent **in isolation** (separate Agent calls, no shared context) so neither converges on the other or defers to the "louder" one. Collect their answers blind.
3. **Rule.** Weigh: the evidence each brought, the user's preferences in memory, and the actual goal. Pick ONE path. Write the rationale.
4. **Escalate if consequential** (see gates) → present the user both positions + your recommendation; they decide.
5. **Record.** Mnemosyne appends the ruling to `RULINGS.md` (precedent).

## C. Escalation gates (route to the user, never decide alone)
Anything that is **consequential**:
- money / payments / financial moves
- contracts, legal, agreements
- external comms (sending email, posting, opening PRs to others, messaging anyone)
- irreversible deletes / data loss
- access or permission changes
- **touching a real project** (any repo registered in `data/projects.json`) beyond agreed scope - during the pilot, the agents stay on `$ATLAS_HOME`
- anything the user has flagged as their call

Routine/technical conflicts (which refactor, which library, which approach) → Atlas decides alone.

## D. Failure ≠ conflict
`status: failed` (an agent errored, tool broke, build won't run) → Atlas decides **retry / reassign / fix the brief**. This is NOT arbitration - no blind advocacy, no ruling. Only *disagreement between agents* triggers section B.

## E. Standing rules
- Approval gates always on. **No blanket auto-approve.** Agents never get `--yes`.
- Agents never escalate to the user directly - everything up flows through Atlas.
- Trace-sanitized handoffs only (per `HANDOFF.md`).
- After every task, Mnemosyne runs the remember/forget pass + reindexes.

## F. Sub-agent guardrails (harvested from Hermes Agent's delegate model, 2026-06-12)
- **Read-only agents carry no write tools.** Athena (reviewer) and Hermes (researcher/messenger) are scoped in `~/.claude/agents/*.md` to read tools only (no Edit/Write/NotebookEdit) - a reviewer must not be able to edit the code it reviews. (Takes effect on session restart.)
- **Sub-agent (child-agent) blocklist** - an agent that spawns a sub-agent must NOT grant it: writing the shared memory spine (only Mnemosyne writes), sending/posting externally (approval-gated → the user), dispatching further sub-agents (no recursion), or self-approving destructive actions. Children return a trace-sanitized result and dissolve.
- **Only Mnemosyne writes the shared spine.** Other agents propose facts in their handoff `payload`; Mnemosyne distills (ADD/UPDATE/NOOP).

## G. Atlas's bmad commands - PM / orchestration / planning toolkit

Atlas has no `agents/atlas/` directory; these skills are available in the main session. Invoke them via the `Skill` tool.

### Product & project management
- `bmad-agent-pm` - PM agent workflow: intake → prioritize → brief → track.
- `bmad-create-prd` - generate a product requirements document from a brief.
- `bmad-edit-prd` - revise an existing PRD (add/remove/clarify sections).
- `bmad-validate-prd` - validate a PRD for completeness, ambiguity, and testability.
- `bmad-product-brief` - one-page product brief from a raw idea.
- `bmad-create-epics-and-stories` - decompose a PRD into epics and user stories.
- `bmad-create-story` - write a single well-formed user story with acceptance criteria.

### Sprint / scrum
- `bmad-agent-sm` - Scrum Master agent: facilitate sprint ceremonies, track impediments.
- `bmad-sprint-planning` - structure and run a sprint-planning session.
- `bmad-sprint-status` - generate a sprint status report from current task state.
- `bmad-correct-course` - mid-sprint course-correction: identify drift, replan, re-prioritize.
- `bmad-retrospective` - sprint/project retrospective (also listed on Mnemosyne; Atlas runs it, Mnemosyne records).

### Ideation & facilitation
- `bmad-cis-agent-brainstorming-coach` - brainstorming coach: structure an ideation session.
- `bmad-brainstorming` - apply brainstorming frameworks to a product or strategy question.
- `bmad-party-mode` - multi-persona ideation: simulate a round-table of perspectives on a decision.

### System / tooling setup
- `bmad-agent-builder` - build a new bmad agent definition (persona, tools, workflows).
- `bmad-module-builder` - create a new bmad module (task + template + checklist).
- `bmad-workflow-builder` - design a bmad workflow connecting agents and tasks.
- `bmad-bmb-setup` - set up a new bmad monorepo/project from scratch.
- `bmad-init` - initialise bmad in a project (config, skeleton, first agent).
- `bmad-help` - bmad usage guide and command reference.
