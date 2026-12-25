# Agent Self-Close + Feedback-to-Report + Resume Lifecycle (t-134)

> Author: Athena (architecture). Date: 2026-06-27. Status: build-ready for Hephaestus.
> Builds directly ON the closed-loop lifecycle already shipped today
> (`docs/closed-loop-lifecycle-design.md`). Read that first; this design adds the
> durable-Report artifact and the self-close-by-default behavior on top of it.
> Governing constraint (unchanged): minimum-safe, $0, JSON store, no new DB.

## 0. What is already built (do not rebuild)

- Phase 0 watchdog + stale reconciler: `scripts/reconcile_loops.py`, launchd `com.atlas.reconciler` (+ `com.atlas.reconciler-apply`).
- Phase 1 dispatch ledger: `logs/dispatch_ledger.jsonl`, append via `scripts/ledger_append.py` (agent's final action) and `cockpit/lib/ledger.ts` (`send/route.ts` server-side OPEN record). Reconciler flips the kanban THROUGH the cockpit PATCH (single writer).
- Phase 2 reaper: `cockpit/lib/reaper.ts` (pure plan, positive-signal only), `bridge.closeSession` (the one guarded kill), `/api/sessions/reap`, launchd `com.atlas.reaper`.
- Reports page brought to fidelity: `cockpit/components/ReportsView.tsx`. But `/api/reports` only returns `{key,label,kind,body}` aggregated from three SYSTEM files (brief, rulings, watch). It has NO per-agent task-completion reports and none of the reference fields (agent, date, excerpt, points, project).

The genuinely new work here is three things, in order: (1) the durable Report artifact, (2) tightening close-latency so a finished dispatch closes by default rather than lingering, (3) resume. Self-close-as-default is LARGELY already realized by the scheduled reconciler + reaper once a agent emits its terminal signal; do not write it from scratch.

## 1. Decision: a Report is a SEPARATE store, LINKED to the ledger

**Verdict: separate store (`data/reports.jsonl`), keyed back to the ledger by `dispatchId` + `taskId`. Not an enriched ledger record.**

Why not fold it into the ledger:
- The ledger is a CONTROL signal: tiny, machine-read, append-only, `summary` capped at 280 chars, parsed on every reconciler and reaper pass. Inlining report bodies (findings, design notes, points) would bloat every control-plane read and threaten the line-atomic append the reconciler depends on.
- A Report is a CONTENT artifact: human-read, attributed, potentially large, occasionally superseded. Different lifetime, different reader, different size class.
- Coupling forces a bad trade: either cripple the Report (280-char summary) or bloat the ledger. Keep each tight; link them.

Why JSONL and not a `data/reports.json` array:
- Agents write a Report as their final action, same concurrency profile as the ledger close. A JSON array needs read-modify-write, which races when two agents finish at once. JSONL append is line-atomic and race-safe, and it reuses the exact idiom already proven by `ledger.ts` / `ledger_append.py`.
- Trade-off accepted: JSONL is append-history, not a mutable table. That is correct for Reports. A task can have several Reports over its life (re-dispatches); history is a feature, not a bug. The API reduces to "latest per task" or "all" at read time.

Why not a new DB: out of scope by constraint, and unnecessary at this volume (a handful of dispatches/day).

The three existing SYSTEM sources (brief, rulings, watch) become seed Report records that point at their files via `bodyPath`, so one schema and one API serve both the system voice and agent task-reports. The UI is already mostly built for this.

## 2. The enriched Report schema

One record per finished (or superseded) dispatch. `data/reports.jsonl`, one JSON object per line.

| field | type | required | notes |
|---|---|---|---|
| `id` | string | yes | `r-<ms>-<rand>`, mirror `newDispatchId()` |
| `taskId` | string | yes* | links to the board card; `null` only for seed/system reports |
| `dispatchId` | string | yes* | links to the ledger close record (the trigger). `null` for system seeds |
| `agent` | string | yes | lowercase agent id; drives attribution (name/initial/color) via existing `godColorFor` |
| `title` | string | yes | the report headline (distinct from the task title) |
| `category` | enum | yes | semantic badge + color: `design` `review` `research` `build` `postmortem` `finding` `system` |
| `kind` | enum | yes | RENDER hint only: `markdown` `log` `json` `text` |
| `project` | string | no | project key (e.g. `atlas-agent-kit`), for the project tag |
| `status` | enum | yes | mirrors the terminal ledger status: `done` `failed` `blocked` (`system` for seeds) |
| `date` | ISO string | yes | completion time (== ledger close `ts` for agent reports) |
| `excerpt` | string | yes | one to two sentence summary for the list rail; reuse the ledger `summary` if nothing richer |
| `points` | string[] | no | the bullet list the reference UI renders (key findings / what shipped) |
| `body` | string | one-of | inline markdown/text, ONLY when under the size cap (see below) |
| `bodyPath` | string | one-of | repo-relative path to a file-backed body (large reports, design docs) |
| `parentReportId` | string | no | set on a resume re-dispatch; chains reports for the same task |

`category` vs `kind` split is deliberate: `category` is WHAT the work was (drives the type badge the reference wants); `kind` is HOW to render the body (the current `KIND_COLOR` logic moves to `category`; `kind` only routes to BriefBody / RulingsBody / JsonTree). System seeds: brief -> `{category:"system", kind:"log"}`, rulings -> `{category:"system", kind:"markdown"}`, watch -> `{category:"system", kind:"json"}`.

**Body size rule (load-bearing):** inline `body` only when under a cap (recommend 4 KB). Anything larger MUST use `bodyPath` (this very design doc is a `bodyPath` report). This keeps each JSONL line small enough that append stays atomic and the list read stays cheap. `body` and `bodyPath` are mutually exclusive; if both are absent the detail view shows the excerpt + points only.

### Sample record (this task)

```json
{
  "id": "r-1719520200000-a1b2c3",
  "taskId": "t-134",
  "dispatchId": "d-1719500000000-zz99",
  "agent": "athena",
  "title": "Agent self-close + Report + resume lifecycle design",
  "category": "design",
  "kind": "markdown",
  "project": "atlas-agent-kit",
  "status": "done",
  "date": "2026-06-27T19:50:00Z",
  "excerpt": "Reports become a separate race-safe JSONL store linked to the ledger by dispatchId. Self-close stays system-executed and guarded; resume is a fresh re-dispatch seeded with the prior Report.",
  "points": [
    "Report = separate data/reports.jsonl, linked to the ledger, not an enriched ledger row",
    "One final-action command writes Report (first) then the ledger close",
    "Self-close-by-default = agent declares done, the system runs the one guarded kill; no agent kills its own pane",
    "Resume = reopen card + re-dispatch seeded with the prior Report; no pane revival"
  ],
  "bodyPath": "docs/agent-lifecycle-report-design.md"
}
```

## 3. Completion -> Report flow, per dispatch path

Both paths converge on ONE final-action command and ONE ordering rule.

**Ordering rule (non-negotiable): write the Report FIRST, then the ledger close.**
The ledger close is what triggers the board flip and (for tmux) the reap. For a tmux agent the pane can die before a later command runs. So the durable artifact must land before anything can kill the session. Report-first, close-second, every time.

**Fold both into ONE command, do not ship two.** Two separate calls ("run report_write then ledger_append") reintroduce split-brain: the agent runs one and forgets the other. Extend the EXISTING `scripts/ledger_append.py` with optional report args rather than adding a new script. `ledger_append.py` is already allow-listed in `agent-permissions.json` and already cited in all 14 `AGENT.md` files; a new script re-pays that plumbing. New optional args: `--title`, `--category`, `--project`, `--points` (repeatable), and `--body` or `--body-file` (`--body-file docs/x.md` sets `bodyPath`, large inline content auto-spills to a file under the cap). When the report args are present it appends the Report line to `data/reports.jsonl` FIRST, then the ledger close line as today. `--summary` still feeds both the ledger `summary` and the report `excerpt` if no separate excerpt is given. Backward compatible: a bare `ledger_append.py --task --status` with no report args behaves exactly as now (no report emitted), so nothing breaks.

### Path (a) Claude Code Agent/Task subagent (ephemeral, already auto-closes)
The subagent already ends on its own; the reaper never touches it (reaper PATH-B gate, `reaper.ts:131` skips any `path != "tmux"`). The ONLY gap is that its result goes to Atlas's transcript and nowhere durable. Fix: the agent runs the combined `ledger_append.py` (report args + `--path agent`) as its final Bash action, BEFORE emitting its final message. The Report is durable before the subagent returns. This is behavioral (no server chokepoint: `SubagentStop` was verified unusable, see closed-loop doc §4). Backstops: (1) a "close record with no matching report" alarm in the daily digest; (2) Atlas, who literally receives the subagent's final message, can backfill a Report from it.

### Path (b) cockpit tmux agent (persistent, the ones that linger)
`send/route.ts` already wrote the OPEN ledger record when the dispatch carried a taskId. The agent runs the same combined `ledger_append.py` (report args + `--path tmux --session agent-<id>`) as its final action. Report lands first, then the close. The close drives the flip + reap (section 4). No pane parsing on the happy path.

## 4. Self-close as default

### The conflict, stated plainly (Athena flag, needs the user's call)
The task brief says the tmux agent should "close its own session after writing the Report." Taken literally, that means a agent runs `tmux kill-session` on its own pane. That directly contradicts an already-approved invariant from the closed-loop design: `bridge.closeSession` is the EXACTLY ONE implementation of the guarded kill (the most dangerous op in the system), single-sourced so the TOCTOU busy/prompt re-check can never be bypassed. A agent killing its own pane would be a second, unguarded implementation, and it would also race (the command issuing the kill dies with the session, which can truncate a trailing write) and trip the permission-prompt-in-noninteractive-pane hang that `ledger_append.py` exists to avoid.

**Recommendation: realize "self-close as default" as "the agent DECLARES done; the system EXECUTES the one guarded kill, promptly."** From the human's view the agent finishes and its session disappears with no human in the loop, which IS self-close. The dangerous kill stays single-sourced and guarded. The user keeps the veto: if he wants the literal agent-kills-own-pane, say so and accept the second-implementation risk; my engineering recommendation is against it.

### How a agent knows it is truly done (a literal question in the brief)
**Done is explicit, never inferred.** A dispatch is done when, and only when, the agent runs the terminal `ledger_append.py` itself. The system NEVER infers done from idle (that is the §5 rule of the closed-loop design: idle stays alarm-only, never auto-close). A agent mid-multi-step simply has not run the command yet, so no close record exists, so nothing flips or reaps. There is no heuristic and no clock; there is only the agent's own explicit terminal record. This is what makes self-close safe.

### Making the close prompt (the causal chain)
Today the close is bounded by two independent crons (reconciler-apply flips, then reaper closes). To make self-close feel like self-close rather than "closes within ~30 min," collapse them into one causal chain:

**The reconciler-apply pass, immediately after it flips a card to its terminal column, triggers a guarded reap of that card's session in the same run.** The single writer that creates the positive signal (the board flip) is the right place to trigger the guarded close, because it already knows the signal it just produced. Implementation: after a successful PATCH to done/failed/blocked, POST `/api/sessions/reap` scoped to that one session (add an optional `session` filter to the reap route). The reap still runs the full `computeReapPlan` + `bridge.closeSession`, so all existing guards hold. Best-effort: if the reap POST fails it MUST NOT break the flip (wrap it, swallow, like `appendLedger`).

Alternative for instant close (one line for the user, NOT recommended as default): a synchronous `/api/dispatch/complete` the agent calls as its final action, which writes report + ledger close + board flip + guarded reap server-side in one shot. It removes all latency but adds a SECOND caller of the board PATCH, bending the single-writer invariant. Recommend the reconciler chain; keep this in the back pocket only if instant close becomes a real requirement.

### Self-close vs reaper-backstop handoff (no double-act)
The standalone `com.atlas.reaper` cron stays AS THE BACKSTOP for anything the chain misses (agent emitted close but the chained reap threw; cockpit was briefly down). There is no double-act risk because the kill is idempotent on both ends:
- `computeReapPlan` skips a session that is `!live` ("session not alive, nothing to reap").
- `bridge.closeSession` treats an already-gone session as success (`killed (already gone)`).
So if the chain already reaped, the cron is a no-op; if the chain missed, the cron catches it. Both reuse `computeReapPlan`, so the same guards apply in both: `stillOpen` (never reap a session with ANOTHER open dispatch, e.g. finishing task A while task B is open on the same agent) and `PROTECTED_SESSIONS` (never reap `atlas` or a parked human chat). One sentence, but it is the footgun: the chain must call `computeReapPlan`, not a shortcut kill.

Path (a) needs no reaper at all (no tmux session; reaper PATH-B gate excludes it). Its "close" is the subagent ending; its durability is the Report.

## 5. Resume / call-back

A closed tmux session is GONE. Resume is therefore NOT pane revival; it is a fresh re-dispatch SEEDED with the prior Report as context. The Report is the durable handoff that makes a stateless agent continue coherently.

**The mechanism, three steps:**
1. **Reopen the card.** Set the task col back to `in-progress` (through the cockpit PATCH, the single writer). Required: if the card stays at `done`, the new completion's target equals the current column and the reconciler treats it as a no-op (column-diff secondary guard), so the resume would never re-close.
2. **Re-dispatch seeded.** Re-dispatch the same agent with the new ask plus the prior Report injected. Path (b): POST `/api/chat/send` with `agent` + `taskId` + a message that embeds the latest Report's body/points for that task. Path (a): Atlas's dispatch prompt carries the prior Report. The reopen + re-dispatch is the "resume" action surfaced on the Reports page (a Resume button) or run by Atlas.
3. **New completion -> new Report.** The agent finishes and runs `ledger_append.py` again. A NEW close record (new `dispatchId`, new `ts`) is emitted, and a NEW Report is appended with `parentReportId` pointing at the prior one. The reports for a task form a chain ordered by date; the UI shows the latest and can expand history.

**Why this works against the reconciler idempotency (verified, not assumed):** `_signature(rec)` in `reconcile_loops.py` is a sha256 over the WHOLE record. Every completion line carries a unique `ts` (and `dispatchId`), so a genuinely new completion produces a DIFFERENT signature and IS re-applied. The "a reopened task is never re-closed" property only protects against re-applying the SAME (already-seen) record; it does not block a new dispatch's new record. No reconciler change is needed for resume, PROVIDED step 1 reopens the card so the flip is not a column-diff no-op.

"Call it back" is just a re-dispatch; there is no stateful revival anywhere in the system.

## 6. System-enforced vs behavioral (the honest split)

**System-enforced (machinery, cannot be forgotten):**
- The Report store + read API (`data/reports.jsonl`, `cockpit/lib/reports.ts`, `/api/reports`).
- The causal close chain: ledger close -> reconciler flip (single writer, PATCH) -> guarded reap (one `closeSession`, TOCTOU re-check).
- The reaper backstop cron, idempotent, positive-signal only.
- The "close record with no matching Report" alarm in the daily digest.
- Idempotent close (no double-act) and the resume signature behavior.

**Behavioral (agent/Atlas discipline, ALWAYS backstopped, never relied on):**
- The agent writes its own Report as the final action (content quality, points, accurate excerpt). Backstop: missing-report alarm + Atlas backfill from the returned message (path a) or pane transcript (path b).
- `taskId` travels with the dispatch (the irreducible seed, unchanged from the closed-loop design).
- The agent declares done ONLY on a real positive signal (build green, review passed). The Report is a CLAIM, exactly like the ledger close; it does not certify correctness. A later review Report can supersede it. Correctness is the review gate's job (Athena) plus the agent's verify-before-claim, not the lifecycle's.

## 7. Files Hephaestus will touch

NEW:
- `data/reports.jsonl` (Phase A artifact; do not pre-create empty if it complicates seeding).
- `cockpit/lib/reports.ts` (types + `appendReport` + `readReports`, mirror `ledger.ts`; non-throwing).
- `scripts/report_write.py` is NOT created. Reports are emitted by extending `ledger_append.py` (see EDIT).

EDIT:
- `scripts/ledger_append.py` (Phase A): add optional report args (`--title --category --project --points --body|--body-file`); when present, append the Report line to `data/reports.jsonl` FIRST, then the ledger close. Backward compatible.
- `cockpit/app/api/reports/route.ts` (Phase A): read `data/reports.jsonl` + the three system seeds; return enriched records (list = metadata + excerpt + points, no large body). Add a detail path (`/api/reports/[id]` or `?id=`) that returns the full body, reading `bodyPath` from disk when present.
- `cockpit/components/ReportsView.tsx` (Phase A): render agent (name/initial/color via `godColorFor`), date, project, category badge (move `KIND_COLOR` to a category palette), excerpt, points; keep the existing body renderers keyed off `kind`. Add the Resume button (Phase C wiring).
- `agents/SPINE.md` + 14x `agents/*/AGENT.md` (Phase A): extend the existing completion-contract block, the final action now also writes a Report (same one command).
- `scripts/reconcile_loops.py` (Phase B): after a successful flip in `--apply`, POST the scoped reap (best-effort, swallow errors); add the "close-without-report" alarm line to the digest output.
- `cockpit/app/api/sessions/reap/route.ts` (Phase B): accept an optional `session` filter so the chain can reap exactly one session.
- `cockpit/config/agent-permissions.json` (Phase A): confirm the extended `ledger_append.py` invocation is still covered by the existing allow entry (it is the same script, so likely yes; verify the arg pattern is not over-narrow).

## 8. Phased build plan (smallest loop-closing slice first)

**Phase A. Report store + Agent-dispatch results land as Reports. SHIP FIRST.**
The smallest slice that closes the actual gap: a finished dispatch now produces a durable, attributed Report, and path (a) finally has its missing artifact.
- `cockpit/lib/reports.ts` + `data/reports.jsonl`.
- Extend `ledger_append.py` with report args (report-first ordering).
- Rewrite `/api/reports` to merge seeds + reports.jsonl and return the enriched fields; add the detail/body path.
- Update `ReportsView.tsx` to the reference fields.
- Charter rule in SPINE + all AGENT.md.
- Verify: dispatch a real agent task end-to-end, confirm a Report lands and renders with agent/date/excerpt/points/project.

**Phase B. Self-close-by-default latency + handoff.**
- Reconciler-apply triggers the scoped guarded reap after a flip (best-effort).
- Optional `session` filter on `/api/sessions/reap`.
- "Close-without-report" alarm in the digest.
- The reaper cron stays as backstop; verify idempotency (chain + cron, no double-kill).

**Phase C. Resume + polish (data-pulled, only when wanted).**
- Resume action (reopen card -> re-dispatch seeded with prior Report), `parentReportId` chaining, report history in the UI.
- List/detail split if the payload grows; per-task latest-only collapsing.

## 9. Risks (blunt)

- **A agent self-closing before the work is truly durable/correct.** The agent declares done + writes a Report + the session gets reaped, while the build is actually red. The Report claims success and the session is gone, so you cannot inspect the pane. The lifecycle does NOT and cannot verify correctness; it only requires the explicit terminal signal and the board flip. Mitigation: Report is a claim (like the ledger), correctness is the review gate + verify-before-claim, a review Report supersedes a wrong one, and the report-first ordering guarantees the artifact survives even if the close races. State this honestly; do not let the Report imply certification.
- **Path (a) Report lost if the agent forgets.** No server chokepoint exists (SubagentStop unusable). Residual gap, same class as the taskId-seed gap. Backstops: missing-report digest alarm + Atlas backfill from the returned message. Real, accepted, surfaced.
- **Body bloat / append atomicity.** A large inline body in a JSONL line threatens atomic append and bloats list reads. Mitigated by the 4 KB cap + `bodyPath` for large reports; the list endpoint never ships full bodies.
- **Coupling board-write with session-kill in the reconciler.** If the chained reap throws it must not break the flip. Wrap best-effort. The cron backstop covers a missed chain reap.
- **Concurrency.** JSONL line-atomic append is the whole reason for the store choice; a JSON array would race on concurrent agent writes. Do not "simplify" to an array.
- **Over-engineering (the standing Phobos risk).** Self-close is mostly already realized by the existing reconciler + reaper. Phase A is the only must-build. Phases B and C are pulled by real friction, not built on spec.
