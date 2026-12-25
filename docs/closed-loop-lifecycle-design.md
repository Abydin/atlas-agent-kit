# Closed-Loop Lifecycle - Build-Ready Design

> Author: Athena (architecture). Date: 2026-06-27. Status: ready for Hephaestus.
> Unifies t-127 (task-status lifecycle), t-125 (agent session lifecycle), t-126 (failure/stall alerting) into one lifecycle.
> Governing constraint: the Phobos/Atlas verdict in `self-improving-pantheon-vision.md` - minimum-safe-version, data-first, smallest thing that closes the loop. No grand framework.

## 1. The root cause, stated precisely

The pantheon was built to SHOW state, not MAINTAIN it. Every dispatch is a one-way send with no return obligation:

- A dispatch creates work but registers no *expectation* that the work will be closed. Nothing is watching for "this never came back."
- The CLOSE side (flip task to done, end the session) depends on Atlas remembering to do it by hand. Memory is the disease, not the cure.
- Liveness was checked by HTTP 200, which a squatter satisfied for 2 days.

The fix is not "remember harder." It is: **every open loop must be observable, and an unclosed loop must alarm on its own.** Make the OPEN side declare an expectation; let a reconciler guarantee the CLOSE side is at least *noticed* if it doesn't happen.

## 2. The two dispatch paths (grounded in the code)

**Path (a) - Claude Code Agent/Task subagent** (how Atlas dispatches agents, e.g. this very task).
Synchronous from Atlas's view: the subagent runs and returns its final message into Atlas's turn. The return *exists at the model layer* - Atlas literally receives the result - but it is wired to nothing. The dispatch carries no taskId, so even if Atlas wanted to auto-flip a card, there is no link. **There is no server-side chokepoint for this path** unless a hook provides one (see §4).

**Path (b) - long-lived cockpit tmux agent sessions** (`claude --agent <agent>`, `bridge.ts:ensureSession`).
Asynchronous/persistent. Driven by `send-keys` (`cockpit/app/api/chat/send/route.ts` → `sendToSession`), read by `capture-pane` parsing (`/api/chat/transcript`, `/api/research/sync`). No terminal state, no close, no task link. `bridge.ts:isBusy` (spinner visible) is the only liveness signal. **This path HAS a server-side chokepoint: `send/route.ts` runs server-side and can stamp an open-record when a message carries a taskId.**

State this asymmetry plainly: the open/close contract is **not uniformly system-enforced** across both paths. Path (b) can be enforced at `send/route.ts`; path (a) cannot, unless `SubagentStop` works (§4).

### Working patterns to reuse (do not reinvent)
- `cockpit/app/api/research/sync/route.ts` - the PROVEN return-path: poll a agent's pane, parse ask→reply blocks, match a reply back to a record by identifying text embedded in the ask, skip if `isBusy`. This is the template for the fallback completion-detector.
- `cockpit/app/api/tasks/route.ts` PATCH - already flips any task field. The reconciler writes *through* this, not direct-to-file.
- `scripts/morning_brief.sh` - already appends conditional sections (pantheon drift, watchers, learned, curator), silent when clean, pushes ntfy. The alarm surface already exists; we add a section.
- `bridge.ts:listSessions` returns tmux `session_activity` (unix secs) - **idle detection is already free**. `detectPrompt` (pending permission/human prompt) and `isBusy` (mid-generation) are the do-not-reap signals.
- launchd plists (`com.atlas.*.plist`) are the scheduler. `StartCalendarInterval` (brief @ 07:00) and `StartInterval` (health watchdog).

## 3. The completion contract (single, path-agnostic)

A agent, as its **final action**, appends one JSON line to an append-only ledger:

`$ATLAS_HOME/logs/dispatch_ledger.jsonl`
```
{"dispatchId":"d-...","taskId":"t-127","agent":"hephaestus","path":"agent|tmux",
 "session":"agent-hephaestus","status":"done|failed","ts":"<iso>","summary":"<one line>"}
```

Why a ledger and not "agent PATCHes tasks.json directly": **single-writer invariant.** Agents only *emit a claim*; one reconciler is the sole writer to the board. This mirrors research/sync (agents emit into the pane, one route reconciles) and prevents 14 agents stomping the kanban or racing the cockpit UI's `writeStore`.

Both paths emit the same record because both are Claude Code agents with Bash/Write, running in `ATLAS_HOME`. No fragile pane parsing required for the happy path.

Defense in depth (three layers, weakest-to-strongest enforcement):
1. **Primary (behavioral):** agent writes the record as its charter-mandated last step.
2. **Fallback (system):** reconciler infers an unclosed loop from existing signals (card untouched since dispatch + session done/idle) and **ALARMS** - it does not silently flip.
3. **Backstop (system):** stale-detector alarms on anything that fell through both.

The contract degrades safely: if a agent forgets, nothing is lost or wrongly closed - it surfaces as an alarm.

## 4. Linkage: taskId at dispatch (the irreducible behavioral seed)

Dispatching IS the assertion "this task exists and is in-progress." The one thing that cannot be eliminated by machinery: **the taskId must travel with the dispatch.**

- **Path (b) tmux:** `send/route.ts` accepts an optional `taskId`; when present it (i) embeds it in the sent message (same trick research uses to tie pane replies to records) and (ii) writes an OPEN ledger record server-side. This half is *system-enforced*.
- **Path (a) Agent:** Atlas's dispatch prompt carries the taskId, and the subagent echoes the completion sentinel in its final message. Enforcement options, best-first:
  - **`SubagentStop` hook (VERIFY BEFORE BUILD).** Hooks are already live here (`UserPromptSubmit`, `PreCompact` in `~/.claude/settings.json`). IF `SubagentStop` fires for Task-tool subagents AND its payload exposes the subagent's final message, it is the server-side chokepoint for path (a): subagent echoes `<<DISPATCH taskId=.. status=.. summary="..">>` → hook parses → appends ledger. This converts path (a)'s close from behavioral to system-enforced. **Do not assume it works - Hephaestus verifies the event fires and the payload shape first; if not, path (a) stays behavioral + caught by the stale-detector.**
  - **VERDICT (Hephaestus, Phase 1, 2026-06-27): SubagentStop is NOT usable as the backstop - UNRESOLVED GAP.** Verified via the claude-code-guide agent against the official Claude Code docs:
    - It DOES fire for Task/Agent-tool subagents (frontmatter `Stop` hooks are auto-converted to `SubagentStop`). That half is fine.
    - But the payload is metadata only (`session_id`, `transcript_path`, `cwd`, `hook_event_name`, `agent_type`, `agent_id`, `effort`). **The subagent's final message text is NOT in the payload**, so the completion sentinel cannot be read directly.
    - Recovery via `transcript_path` is possible in theory but operationally unreliable: the JSONL schema is undocumented, "last assistant message" is ambiguous across multi-turn/tool-call subagents, and there is no documented guarantee the transcript is flushed/final when the hook fires (a read race). The dispatch `prompt` (which would carry the taskId) is not exposed to the hook; `agent_type` identifies the subagent TYPE, not the dispatch instance, so the taskId is not recoverable except via fragile naming tricks.
    - **Consequence:** path (a) close stays BEHAVIORAL (Atlas/the agent appends the ledger record via `scripts/ledger_append.py`), backstopped only by the Phase 0 stale-detector. No `SubagentStop` hook was wired. Revisit only if Anthropic documents a final-message field or a stable transcript contract.
  - Behavioral fallback: Atlas appends the ledger record on subagent return.

Frame for Hephaestus: linkage is one server-side change (`send/route.ts`) + one charter rule (carry taskId) + one verify-then-maybe-wire hook. Phase 0 needs none of this - it works on already-carded tasks (§7).

## 5. Session lifecycle + reaper (the footgun - read carefully)

**Close-on-done is the entire reaper. Generic idle-reap is alarm-only.**

Reasoning (this is the t-125 trap): a human cockpit chat with a agent is a `agent-<id>` session with **no dispatch at all** (`send/route.ts` → `ensureSession(agent)`). So "no open dispatch" is TRUE for it. Reaping on "idle + no open dispatch" therefore kills the exact thing t-125 forbids. The absence of a dispatch is NOT a safety signal - it is equally true of finished dispatches, parked human chats, and manual spawns. Reap only on a POSITIVE signal.

**The reaper (system-enforced):**
- Trigger: reconciler flips task T to done/failed → close T's agent session IF, re-checked *immediately before* `tmux kill-session`:
  - not `isBusy(pane)`, AND
  - `detectPrompt(pane)` is null (no pending permission/human prompt), AND
  - that session has no OTHER open ledger dispatch, AND
  - session != `atlas` (never reap the human's own session).
- TOCTOU: re-capture and re-check the pane in the same call right before kill - reuse the `answerPrompt` idempotency pattern (`bridge.ts:240`). The scan→kill gap is where a human starts typing.

**Generic idle-reap: alarm-only, never auto-kill.**
After close-on-done works, the only idle sessions left are human chats and manual spawns - the ones you must not touch. So the brief surfaces "idle session `agent-X`, no known dispatch, idle 3d - kill manually?" and the human decides. (Per Hermes: never auto-kill is the rule; detect-and-alarm.)

**Stuck vs slow:** a busy spinner = active (esc-to-interrupt visible) = leave alone. Detecting "busy but stuck" requires cross-run pane snapshots (stateful, and the `for Ns` timer changes anyway) - **deferred**; lean on idle + nonce-health instead.

Definitions: `idle = alive AND !busy AND !pending-prompt AND (now - session_activity) > IDLE_MIN`. Default `IDLE_MIN = 120`. `done-close` ignores idle time (it is task-driven, not clock-driven).

## 6. Alerting (detect-and-alarm, never auto-kill)

Two latency tiers, both reuse the existing ntfy path in `morning_brief.sh`:

**Tier 1 - immediate (30-min `StartInterval` health job), push on transition-to-failing, debounced:**
- Cockpit prod health FAILS. **Identity-aware, not HTTP 200** - this is the 2-day-crash-loop fix. `/api/health` echoes a boot nonce + build id (t-126's `COCKPIT_BOOT_ID`); the watchdog alarms if the nonce is missing/stale/mismatched, NOT merely if it gets a 200. A squatter serving 200 must FAIL the check. Ship the dev/prod port split with it (`next dev -p 8445`, reserve 8444 for prod launchd) - same-port dev is what let the squatter answer.

**Tier 2 - daily digest (morning brief @ 07:00), appended section, silent when clean:**
- Task stale `in-progress` > N days (default 2) - *excluding* continuous-cadence tasks (§8).
- Open ledger dispatch past `expectBy` with no completion record (fire-and-forget that never returned).
- tmux session idle > threshold with no known dispatch (suggest manual kill).
- Broken round-trip: open tmux dispatch whose pane shows no matching reply after it should have produced one (research/sync's matcher, generalized) - Phase 3.

Alert payload (plain text line): `kind | subject (taskId/session) | since | lastActivity | suggestedAction`. No markdown headers (brief is plain text → ntfy).

## 7. System-enforced vs behavioral (so we don't over-engineer)

**System-enforced (machinery):**
- Reconciler: ledger → task PATCH; stale-detector; expectBy-overdue detector.
- Identity-aware health watchdog + immediate ntfy.
- Close-on-done reaper (guarded, positive-signal only).
- Daily brief digest section.

**Behavioral (Atlas/agent discipline - kept minimal):**
- taskId travels with every dispatch (the irreducible seed).
- Agent writes the completion record as its final step.

The design's whole point: behavior is *backstopped*, never *relied upon*. If Atlas forgets to carry a taskId, the dispatch is un-carded and Phase 0 can't see it - that is the one residual gap, and it is exactly what Phase 1 linkage formalizes. State this seam honestly: **Phase 0 closes the VISIBLE (carded) loop; the un-carded fire-and-forget is a Phase 1 problem.**

## 8. Continuous / recurring state (t-127)

Distill (t-006) and metric-watch (t-004) are charters, not discrete tasks - they rot in `in-progress`. Smallest fix: add `meta.cadence: "continuous"` to such tasks. The stale-detector EXCLUDES `cadence==continuous` from the "stale in-progress" alarm. No new kanban column now (that is a UI change); add a 5th column later only if the user wants the visual lane. The flag is the load-bearing part.

## 9. Files Hephaestus will touch

NEW:
- `scripts/reconcile_loops.py` - the reconciler: read ledger + tasks.json + tmux sessions + /api/health; PATCH done/failed via HTTP; emit alarm lines to stdout. Pure-read in Phase 0.
- `cockpit/app/api/health/route.ts` - boot-nonce + build-id echo (t-126).
- `~/Library/LaunchAgents/com.atlas.reconciler.plist` - `StartInterval` ~1800s; runs the health/stale watchdog + immediate ntfy on transition.
- `logs/dispatch_ledger.jsonl` - Phase 1 artifact (do NOT create in Phase 0).

EDIT:
- `scripts/morning_brief.sh` - append the loops/health digest section (same idiom as watchers/curator).
- `cockpit/lib/bridge.ts` - add guarded `closeSession()` (re-check busy/prompt then `kill-session`) + idle/dead classifiers built on `listSessions` activity. (Phase 2.)
- `cockpit/app/api/chat/send/route.ts` - accept + stamp `taskId`, write OPEN ledger record. (Phase 1.)
- `cockpit/package.json` - `next dev -p 8445` (Phase 0, rides with health).
- `agents/SPINE.md` + per-agent `AGENT.md` - charter rules: carry taskId; write completion record as final step. (Phase 1.)
- `data/tasks.json` - `meta.cadence:"continuous"` on t-004/t-006 and future charters. (Phase 1.)

Discrete one-time fix (do NOT fold into lifecycle work, or it gets lost): `resolveFollowup` in `cockpit/app/api/research/route.ts:123` has zero callers - the cockpit UI never calls it when a human answers a followup. Wire that one caller. It is a plain wiring bug, not lifecycle machinery.

## 10. Phased build plan (smallest loop-closing slice first)

**Phase 0 - Observability of the loop (read-only, zero-risk). SHIP FIRST.**
- `reconcile_loops.py` (read-only): stale carded `in-progress` > 2d (ex-continuous); idle tmux sessions; cockpit nonce-health.
- `/api/health` nonce + dev/prod port split.
- `com.atlas.reconciler.plist` (30 min) → immediate ntfy on health transition; brief append for the daily digest.
- Writes nothing to the board, kills nothing. Would have caught all four of today's failures (stale t-079, 3-day idle agent-hermes, 2-day crash-loop, and an overdue dispatch). Generates the data Phase 1 needs.

**Phase 1 - Close the active loop.**
- Dispatch ledger + completion contract. `send/route.ts` taskId stamping (path b, system-enforced). VERIFY `SubagentStop` → wire path (a) if it works, else behavioral + backstop. Reconciler gains WRITE (PATCH done/failed through the API). `meta.cadence` continuous flag. Charter rules.

**Phase 2 - Session lifecycle.**
- Close-on-done reaper (guarded, positive-signal, TOCTOU re-check). Idle sessions stay alarm-only. Ship reaper alarm-only first, observe a week, then enable close-on-done.

**Phase 3 - Pulled by data, only if needed.**
- Broken-round-trip detection, expectBy SLAs, cockpit live health rail (`/api/health/loops`).

## 11. Risk (blunt)

- **The reaper killing a live human chat is the one severe footgun.** Mitigated by: close-on-done only (positive signal), atlas-session exclusion, immediate-pre-kill busy/prompt re-check, idle-reap downgraded to alarm-only. If in doubt, Phase 2 ships alarm-only and a human pulls the trigger. Reaping is the last thing built and the first thing to keep manual.
- **`SubagentStop` may not fire or may not expose the final message.** Then path (a) close stays behavioral; the stale-detector still catches it. Not a blocker - verify, don't assume.
- **Single-writer can still be violated** by the cockpit UI's `writeStore`. The reconciler writes through PATCH (HTTP) when cockpit is up; cockpit-down is itself an alarm. Low volume, but real.
- **Over-engineering is its own risk** (Phobos's #1). Everything above past Phase 0 is data-pulled. If Phase 0 alarms turn out to be enough discipline at this volume (~handful of dispatches/day), stop there.

## 12b. Phase 1 build notes (Hephaestus, 2026-06-27) - seams hit

- **No `failed` kanban column.** Cols are todo/in-progress/done/blocked. Mapping used by the reconciler: `done→done`, `failed→blocked`, `blocked→blocked` (set `progress:100` only on done). A failed/blocked dispatch lands in `blocked` (visible for a human), never silently in `done`. A 5th "failed" lane is a later UI call.
- **Round-table is NOT a dispatch path.** `cockpit/app/api/roundtable/route.ts` is a synchronous $0 OpenRouter LLM call - no tmux session, no closeable work - so it gets no taskId stamping. Path (b) linkage = `chat/send/route.ts` only. Stated honestly so "path b" is not over-claimed.
- **Behavioral seed lives in `AGENT.md`, not just `SPINE.md`.** Verified: zero `AGENT.md` files reference SPINE, and agents spawn via `claude --agent <agent>` (loads AGENT.md). A rule in SPINE alone would be a silent no-op - the exact failure class this project kills. The completion-contract block was duplicated into all 14 `agents/*/AGENT.md`; SPINE holds the canonical copy + the SubagentStop caveat.
- **Append needs a permitted command.** Agents' Write tool cannot append and a bare `>>` redirect trips a permission prompt (= hang = silent miss) in a dispatched pane. Added `scripts/ledger_append.py` + explicit allow entries in `cockpit/config/agent-permissions.json`.
- **Idempotency.** Reconciler keeps a processed-signature state file (`logs/reconciler_ledger_state.json`): state-file is PRIMARY (a reopened task is never re-closed), column-diff is SECONDARY (already-at-target records are no-ops). `--shadow` writes nothing (not even state); `--apply` refuses when cockpit health != HEALTHY (single-writer; no direct-to-file fallback).

## 12. Highest-leverage phase to build first

**Phase 0: the read-only, identity-aware health + stale reconciler that only ALARMS.**
It is the smallest change, carries zero risk (writes nothing, kills nothing), directly fixes the SILENT-failure root (the system finally watches its own open loops), and produces the ledger/usage data every later phase depends on. It would have caught every one of today's four failures. Build it, run it for a week, and let real signal pull Phases 1-2 into existence.
