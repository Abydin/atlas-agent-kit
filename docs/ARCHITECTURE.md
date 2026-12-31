# Architecture

atlas-agent-kit is four cooperating parts around one directory of plain files. There is no database and no required cloud service.

```
                    +-----------------------------+
   you  <---------> |  cockpit  (Next.js, :8444)  |
                    +--+------------+----------+--+
                       |            |          |
        reads/writes   |            |          | spawns / messages
                       v            v          v
        data/*.json   logs/*.jsonl  memory     tmux sessions (one per agent)
        (tasks,       (ledger,      folders             |
        approvals,     alerts,      (markdown)          | tool calls
        reports)       dispatch)                        v
                                              guardrail hooks (PreToolUse)
```

`ATLAS_HOME` (default: the repo root) is the base of every path. Nothing writes outside it except the memory folders you configure and the optional marker files under `~/.claude/atlas-goahead/`.

## 1. Cockpit (`cockpit/`)

A Next.js app router project. Pages are client components that poll JSON route handlers under `app/api/`. State is files:

| State | File | Writer |
|---|---|---|
| Task board | `data/tasks.json`, `data/tasks_archive.json` | cockpit PATCH (single writer) |
| Approvals queue | `data/approvals.json` | cockpit; agents stage, you decide |
| Reports | `data/reports.jsonl`, `data/report_bodies/` | `scripts/ledger_append.py` |
| Dispatch ledger | `logs/dispatch_ledger.jsonl` | `scripts/ledger_append.py`, cockpit |
| Alerts | `logs/alerts.jsonl` | `cockpit/lib/alerts.ts` |
| Routing | `config/model-routing.json`, `config/runtime.json` | config room |

Key modules in `cockpit/lib/`:

- `bridge.ts`: spawns and messages agents in tmux sessions, builds the per-agent permission settings from `cockpit/config/agent-permissions.json`, and builds the per-agent MCP config (deny by default).
- `outwardGate.ts`, `spendGate.ts`, `crossRepoGate.ts`: the intent gates. See `docs/SAFETY-MODEL.md`.
- `pantheon.ts`: reads the roster table in `agents/PANTHEON.md` and each charter.
- `modelRouting.ts`: resolves provider and model per agent, with a capped (free model) fallback.
- `memoryRoots.ts`: the allowed memory folders, from the shared memory config.
- `roundtable*.ts`, `projector/`: a multi-agent discussion room and a presentation surface.

`cockpit/middleware.ts` rejects cross-site browser writes. Plain HTTP clients with no `Origin` header (curl, scripts) pass, because local automation needs them.

## 2. Agents (`agents/`)

Each role has `agents/<name>/AGENT.md`: front matter (name, role, color, status) plus a charter with what the agent does, its boundaries, its skills, and a completion contract. `PANTHEON.md` is the roster the cockpit parses. `HANDOFF.md` defines the result block every agent returns. `ATLAS.md` is the coordinator runbook: decompose, dispatch, collect, arbitrate, escalate.

Rules baked into the design:

- Dispatch flows down, results and escalations flow up. Agents never escalate to the human directly.
- A circuit breaker halts a task after 5 result blocks without `status: done`.
- Conflicts are argued in isolation and ruled on by the coordinator, who must justify an override. Rulings are logged in `agents/RULINGS.md`.
- Completion is a claim, not a board edit: the agent runs `scripts/ledger_append.py`, and one writer updates the board.

### Optional role context utility

`python3 scripts/role_context.py list` discovers bundled role directories. `recall <role> <query>` performs bounded, deterministic lexical matching over that role's directly contained Markdown skill notes. It returns short JSON evidence excerpts to the caller, not new permissions. It does not alter the source corpus, automatically inject instructions, perform dispatch, or rely on provider APIs. See [Role context and portable handoffs](ROLE-CONTEXT.md). Existing tmux dispatch and approval wiring remain unchanged.

## 3. Memory layer (`scripts/`, `facade/atlas_memory.py`)

Propose, approve, apply. Nothing is written to a memory folder without a human decision.

```
session notes -> distill_session.py          (propose: ADD/UPDATE ops as JSON, dedup advisory only)
              -> POST /api/memory/distill    (stage: queue in approvals.json)
              -> you approve in the cockpit
              -> apply_distill.py            (apply: confined write, snapshot before UPDATE, idempotent marker)
```

- Folder keys and project roots come from one config (`scripts/memory_config.py`, the file named by `ATLAS_MEMORY_CONFIG`). The cockpit validates `target_folder` against the same keys.
- `apply_distill.py` refuses a path outside every configured folder, snapshots the previous file (bounded retention) before a merge, and stamps an idempotency marker so re-applying is a no-op.
- Recall: `facade/atlas_memory.py` does keyword recall by default and semantic recall when `chromadb` and a local embedding model are available. `scripts/hybrid_recall.py` fuses BM25 with dense vectors. `scripts/recall_hook.py` is a prompt-time hook that injects pointers to relevant memories.
- `scripts/learn.py` and `scripts/apply_skill_learn.py` distill per-agent lessons into `skills/learned.md`, again behind approval.

## 4. Model router (`facade/`)

`router.py` reads `config/models.json` and picks a model by intent and availability across four access modes: local (Ollama), free web (OpenRouter free models), subscription, and per-token API. Paid modes are only chosen when you allow spend. `free_model.py` keeps a pool of free models and `cooldowns.py` backs off models that return transient errors. `cockpit/lib/modelRouting.ts` applies per-agent provider and model choices from `config/model-routing.json` when an agent is spawned, with a fallback chain when the primary provider is capped.

## 5. Guardrails (`scripts/hooks/`)

PreToolUse and PostToolUse hooks for Claude Code. Each reads the tool call on stdin, prints a decision as JSON, and always exits 0. See `docs/SAFETY-MODEL.md`.

## 6. Optional pieces

- `mcp/`: example MCP wiring and a Sheets server with a fail-closed allowlist (an example, not a security product).
- `voice/`: speech-to-text and text-to-speech servers (FastAPI) and a wake-word listener that posts to the cockpit chat route.

## Extension points

- New agent role: see `CONTRIBUTING.md`.
- New outward channel: add a publisher in `cockpit/lib/publishers/` (the `mock` adapter shows the contract). It is reachable only through an approved intent.
- New memory folder: add it to your memory config; no code change.
- New hook: follow the stdin and stdout contract in `scripts/hooks/git_push_gate.py`.
