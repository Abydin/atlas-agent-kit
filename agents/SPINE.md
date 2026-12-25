# The shared spine - what every agent reads, what Mnemosyne writes

> Resolves Athena's "spine asserted, not wired" finding. These are the REAL paths (verified 2026-06-12). The spine already exists from Slices 0-4; the pantheon just reads/writes it through one contract.

## READ interface (all agents, before + during a task)
| Need | How | Path / tool |
|---|---|---|
| Facts, preferences, precedent, registry | `atlas recall "<query>"` (semantic via chroma) or read the markdown | `$ATLAS_HOME/bin/atlas recall` · store: `~/.claude/projects/-home-user/memory/` (index: `MEMORY.md`) |
| Memory graph neighbors | `atlas relate "<name>"` | `$ATLAS_HOME/bin/atlas relate` |
| Code structure / blast radius | CodeGraph MCP (read-only) | `mcp__codegraph__codegraph_explore` / `impact` / `search` |
| Cross-project state | read | `~/.claude/atlas-session.md` |
| Project map (which Mac, paths, status) | recall | memory `project-registry` |
| Prior conflict rulings | read | `$ATLAS_HOME/agents/RULINGS.md` |
| An agent's own playbook | read | `$ATLAS_HOME/agents/<agent>/skills/` |

Semantic store lives at `$ATLAS_HOME/memory/chroma`; chroma is **read** by `atlas recall`. One provider, one spine - agents do NOT stand up their own vector DBs.

## WRITE interface (Mnemosyne only writes the spine; agents write only their own `skills/`)
| Action | How |
|---|---|
| Remember a new/updated fact (ADD/UPDATE/NOOP) | `atlas remember <name> "<desc>" "<body>" [type]` → then reindex: `python3.11 $ATLAS_HOME/scripts/index_memory.py index` → add a line to `MEMORY.md` |
| Log a conflict ruling | append to `$ATLAS_HOME/agents/RULINGS.md` (see its format) |
| Curate an agent's skills | edit `$ATLAS_HOME/agents/<agent>/skills/*.md` |
| Forget (contradiction/stale) | flag-then-confirm; never silent-purge anything Mnemosyne didn't write |

## Discipline
- **Recall before act:** Atlas runs `atlas recall` + checks `RULINGS.md` at the START of a task and injects the relevant context into the agents' briefs. (Wires Mnemosyne's recall step into dispatch.)
- **One writer:** only Mnemosyne writes memory/rulings. Other agents propose facts in their handoff `payload`; Mnemosyne distills them (ADD/UPDATE/NOOP) so the spine doesn't duplicate.
- **Reindex after writes:** semantic recall is stale until `index_memory.py index` runs. Mnemosyne reindexes after a batch of remembers.

## Closing the loop (completion contract - every dispatched agent)
The closed-loop lifecycle (`docs/closed-loop-lifecycle-design.md`) makes every open dispatch observable. Two behavioral seeds, kept minimal because the rest is machinery:
- **taskId travels with the dispatch.** Atlas carries the taskId in the dispatch prompt (path a, Agent/Task subagents) and the cockpit stamps it into the tmux message + writes an OPEN ledger record server-side (path b, `send/route.ts`). A path-b message arrives prefixed `[task t-xxx]`.
- **The agent writes a Report, then the ledger close, as its FINAL action - same command, in that order.** Atlas always gives a dispatch a goal; close the loop by writing the Report AGAINST it (goal → what I did → outcome), then the close, in one call:
  `python3 $ATLAS_HOME/scripts/ledger_append.py --task t-xxx --status done|failed|blocked --summary "<one line>" --goal "<the goal you were given>" --title "<report headline>" --category design|review|research|build|postmortem|finding --points "<key point>" [--body "<writeup>" | --body-file <path>]`
  This appends the Report to `data/reports.jsonl` FIRST, then the completion record to `logs/dispatch_ledger.jsonl` - the single source of "this work finished". Reports accumulate as each agent's track record (what it was asked to do vs. what it delivered), read by Atlas/Mnemosyne to judge performance and decide model/tool/skill upgrades - so the goal and the points are not optional color, they are the record. The reconciler (`scripts/reconcile_loops.py --apply`) is the SOLE writer to the kanban; it reads the ledger and flips the card THROUGH the cockpit PATCH endpoint. Agents only EMIT a claim; they never edit the board directly. **The system closes the session, not the agent** - the reconciler flip and the guarded reaper kill (`bridge.closeSession`) are what actually end a dispatch; an agent never runs `tmux kill-session` on its own pane. The rule is duplicated into each agent's `AGENT.md` because agents load `AGENT.md`, not this spine, at spawn.

> Path-(a) caveat: `SubagentStop` was verified and CANNOT serve as an automatic backstop (it does not carry the subagent's final message; transcript parsing is undocumented and racy). So path (a) close is behavioral, backstopped only by the stale-detector. Don't rely on a hook closing it for you.

## Git discipline for dispatched agents

Never `git checkout` / `restore` / `clean` / `stash` a path you did not edit; a confusing diff means stop and report, not revert it away. Runtime data files (`data/*.json`, logs) are not test residue, they are live board state. `data/*.json` gets mutated ONLY through the cockpit API (PATCH/DELETE `/api/tasks`, etc.), never by direct file write or git restore. If you must overwrite a file, back it up first, then diff after restore as proof nothing was lost.

## Research routing

Any time an agent searches the web, reads a page, or fetches from a platform (X/Twitter, Reddit, LinkedIn, GitHub, YouTube, xiaohongshu, RSS, arbitrary URLs), route it through the **agent-reach** skill. Do not go straight to raw `WebSearch`/`WebFetch`/`curl` when agent-reach covers the source. Run `agent-reach doctor --json` first to pick the live backend, then use the matching command (e.g. `twitter tweet`/`twitter article` for X, Exa for web search, jina for page reads, `gh` for GitHub). Routed, reproducible sourcing is the standard, not raw fetches. The same discipline applies to ALL skills and tools an agent has: reach for the right skill before improvising. Tools an agent does not use are dead weight.

This is the canonical long form. Native agent defs (`~/.claude/agents/<agent>.md`) carry only a one-line pointer to this section - see `lib/godWriter.ts` `renderNativeDef` (defect 6.2 fix). The CLI reads a def literally at spawn with no include mechanism, so the pointer is a reference for an agent (or the user) to read, not an auto-loaded include - don't pretend otherwise.
