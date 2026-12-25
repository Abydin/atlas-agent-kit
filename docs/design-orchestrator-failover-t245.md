# Design: External Supervisor + Read-Only Fallback Atlas (t-245)

- **Status:** DRAFT for review. Design only, nothing here is built.
- **Author:** Athena, 2026-07-05
- **Binding input:** Phobos pre-mortem t-246 (verdict: read-only fallback v1; write path is a separate, later, gated slice). Guardrails A-H below are REQUIREMENTS, not suggestions.
- **Diagnosis input:** Asclepius t-244 (in-session Agent-tool dispatch bypasses every bridge fence; supervisor must be external; g-104; classifier blindness now scoped as t-247).

## 1. Problem

When a Claude 5h/weekly wall hits, the Atlas orchestrator session is dead and cannot rescue itself from inside. Routed agent dispatches already fail over (cockpit `/api/chat/send` -> `resolveGodRoute` -> `runHeadlessDispatch`), but nothing re-creates the ORCHESTRATOR, so Atlas stops until a human returns.

The naive fix (respawn `claude --agent atlas` on OpenRouter/Ollama) is exactly the thing Phobos vetoed: **all safety fences live at the bridge spawn boundary** (`cockpit/lib/bridge.ts` `buildGodSettings`/`resolveGodSettingsPath`, lines 131-174 / 264-285, applied on `provider !== "claude"`; consumed by `ensureSession` at 424-472 and `runHeadlessDispatch` at 601-783). A top-level Atlas dispatching agents in-session via the Agent tool never crosses that boundary (`ensureSession` line 426 deliberately never spawns the `atlas` session, so no fence generation ever ran for it). A respawned Atlas therefore inherits ZERO fences: full Write/Edit, mutating Bash, git, on a weak model, unattended, with no breach alarm.

The central design problem: **how does the fallback Atlas stay fenced?**

## 2. Decision summary

| Decision | Choice | Rejected alternatives |
|---|---|---|
| v1 posture | READ-ONLY fallback Atlas: research/diagnosis/design/triage only; all writes become approval-intents | Write-capable v1 (Phobos veto); do-nothing-until-human (defeats t-245's goal) |
| Supervisor form | New periodic launchd job `com.atlas.supervisor` (StartInterval 60-120s, RunAtLoad, NO KeepAlive), script `scripts/atlas_supervisor.py` | Hooking wall_probe's transition directly (couples detection to actuation, and wall_probe already has one job); KeepAlive daemon (respawn-storm risk documented in com.atlas.resume-parked.plist) |
| Fallback Atlas runtime shape | **Pulsed headless work cycles**: one bounded `claude -p` process per cycle (`--max-turns` capped), spawned by the supervisor on a cadence while capped | Long-lived interactive tmux session (idles after one turn with nobody to prompt it; harder to kill cleanly; unbounded turns; collides with the human `atlas` session) |
| Fencing | **Belt-and-suspenders: (b) process-boundary read-only settings on the fallback Atlas itself AND (a) agent dispatch forced through the cockpit fenced surface** | Either alone. (a) alone leaves the Atlas process itself unfenced; (b) alone leaves no delegation path at all |
| Fallback provider/model | OpenRouter `minimax/minimax-m3` via a new `atlas` entry in `config/model-routing.json` | `local qwen3:8b` (the current table default for a agent with no entry): empirically proven to drown in Claude Code context and lose the Atlas persona ([[reference-local-claude-fallback]], tested 2026-06-09). Must NOT be the silent default for the orchestrator |
| Intent queue | Reuse `data/approvals.json` with a new `kind: "fallback.write-intent"`, written ONLY by a harness helper | New bespoke queue file (violates the "reuse approvals.json, invent nothing" precedent from cappedBuild.ts:284; would need new UI) |

## 3. Non-goals (v1)

- No writes, commits, config edits, or flag flips by the fallback Atlas. Ever, in v1.
- No auto-apply of queued intents. A human (or the returned full-trust Claude, at human direction) applies them.
- No takeover of the human `atlas` tmux session. The walled interactive session is left untouched; it recovers at reset.
- No interactive chat surface for the fallback (cockpit visibility is an open question, not a requirement).
- Not a replacement for the short-reset park/resume path; the supervisor activates ONLY on long/unknown caps (see 6.1).

## 4. Architecture

### 4.1 Supervisor daemon

`scripts/atlas_supervisor.py`, launchd `config/com.atlas.supervisor.plist` (mirror the proven periodic pattern of `com.atlas.resume-parked.plist`: StartInterval + RunAtLoad, no KeepAlive; env block with ATLAS_HOME/COCKPIT_URL/ATLAS_NTFY_TOPIC).

Each tick (all reads fail-closed: any unreadable/corrupt input => no spawn this tick + logged):

1. **Heartbeat** (guardrail G): write `logs/supervisor_heartbeat.json` `{ts, pid, tick_result}` unconditionally, first thing.
2. **Cap-state confirmation** (guardrail C), TWO independent sources must agree:
   - `config/runtime.json`: `claude_capped === true` AND (`claude_capped_until` is null OR still in the future) - i.e. the same expiry semantics as `isClaudeCapped` in `cockpit/lib/model.ts`, reimplemented read-only in Python (like resume_parked.py mirrors parkedDispatch.ts).
   - `logs/wall_probe_state.json`: `last_flipped_state === "capped"` AND `last_checked` fresher than 3 probe intervals (~90 min).
   - **Dependency: g-104 must be fixed first** (wall_probe currently transitions off its own state file only and never reads runtime.json back, wall_probe.py:315-367; a manually-set or stuck flag never self-heals, so the two sources can diverge forever). Until g-104 lands, requirement C is unenforceable. Flagged as a blocking dependency in §9.
   - **Dependency: t-247** (classifier currently blind to real text-mode walls; 352 probes, 0 capped, during real walls per t-244). Without it the probe source never confirms and the supervisor correctly never fires - safe but useless.
3. **Long-cap gate** (composition, §6.1): compute the reset gap. If `claude_capped_until - now <= short_reset_threshold_min` (runtime.json, currently 30), do nothing - the park/resume path owns short caps (`ParkedGodError` pre-step, modelRouting.ts:112-117; `com.atlas.resume-parked` replays at reset). Supervisor acts only on LONG or UNKNOWN (`until == null`) caps.
4. **Arming flag** (guardrail E sibling): `runtime.json.fallback_atlas_enabled === true` required, fail-closed exactly like `capped_build_enabled` (cappedBuild.ts:64-66: absent/false => off). Default **false**; armed only after slice S5's supervised dry-run.
5. **Circuit breaker** (guardrail B): consult `logs/supervisor_state.json` (spawn timestamps, strike count, `breaker_tripped` latch). Hard ceilings (proposed, tune at review): max 4 cycles per rolling 6h, max 10 per rolling 24h, per cap-window. A cycle exiting nonzero or in under 60s = one strike; 3 consecutive strikes trips the latch. A tripped latch is persisted and clears ONLY by explicit human command (`atlas fallback reset-breaker`) - never by time. Any state-file error => treat as tripped (fail-closed).
6. **Single-driver lock** (guardrail D): acquire `logs/fallback_atlas.lock` via O_EXCL containing `{pid, ts}` - mirrors cappedBuild.ts LOCK_PATH (lines 32-34, 118-142) including stale-steal, but stricter: steal only if the recorded PID is dead AND the lock is older than the stale window. Lock held for the lifetime of a cycle process; released when the cycle exits.
7. **Spawn a work cycle** if all gates pass and the cycle cadence is due (proposed: one cycle per 30 min while capped). Before the FIRST cycle of a cap window: trigger a data snapshot (guardrail F; invoke the existing `scripts/snapshot_data.py` / kickstart `com.atlas.data-snapshot`) so `data/**` has a pre-failover checkpoint. ntfy on spawn (guardrail G).
8. **Hard stop / handback** (guardrail D): two independent stop conditions, whichever first:
   - **Clock:** if `claude_capped_until` is non-null and `now >= until`: spawn nothing, SIGTERM (then SIGKILL after grace) any running cycle, release the lock. This is symmetric with resume_parked.py's clock-only resume gate ("the resume gate is JUST the clock", resume_parked.py:16-19), so the fallback is guaranteed dead BEFORE parked dispatches replay on Claude - no double-drive across the reset boundary.
   - **Probe-confirmed clear** (covers `until == null`): runtime says not capped AND wall_probe last_flipped_state == "available" => same kill + release + ntfy "failover ended, N cycles, M intents queued".

### 4.2 The fallback Atlas work cycle

One cycle = one bounded headless process:

```
env <route.env from resolveGodRoute("atlas") under cap>            # ANTHROPIC_BASE_URL=https://openrouter.ai/api,
                                                                   # ANTHROPIC_AUTH_TOKEN=<openrouter key>, ANTHROPIC_API_KEY=""  (modelRouting.ts:144-155)
claude -p "<failover brief>" \
  --agent atlas-fallback \
  --model minimax/minimax-m3 \
  --permission-mode default \
  --settings <generated fallbackAtlas settings file> \
  --mcp-config <generated agent-mcp file> --strict-mcp-config \
  --disallowedTools Task Agent Workflow \
  --max-turns <N, proposed 40> \
  --output-format stream-json --verbose
```

- Spawn config (settings path, mcp path, env, args) is emitted by a small one-shot Node script (`cockpit/scripts/fallback-spawn-config.mjs`, new) that calls the EXISTING chokepoints: `resolveGodRoute` + `buildGodSettings` + `buildGodMcpConfig`/`resolveGodMcpConfigPath`. The Python supervisor never assembles fences itself and never duplicates the merge logic; if the script fails, the spawn is aborted (fail-closed, same contract as resolveGodSettingsPath's throw semantics, bridge.ts:301-305). No dependency on the cockpit server being up for the spawn itself.
- stdout (stream-json) is captured by the supervisor to `logs/fallback_cycles/<ts>.jsonl` - the cycle itself cannot write files, so the supervisor owns the audit trail. Answer extraction can reuse the `extractAnswerFromStreamJson` approach (bridge.ts:540-572) for a digest line.
- `--agent atlas-fallback`: a NEW trimmed agent definition (not the full Atlas persona). Rationale: weak models drown in the full context ([[reference-local-claude-fallback]]); the fallback needs a narrow charter, not the whole identity. The def's prose states the read-only contract (prose is NOT a fence - the settings are - but it shapes behavior). It is spawned directly by the supervisor, so it does NOT need to join GOD_NAMES.
- The failover brief (static template `config/fallback_brief.md`, filled with `{until, cycle_n, last_cycle_log_path}`) instructs: read `data/tasks.json`, the ledger, and the last cycle log; continue research/diagnosis/design/triage on in-flight tasks; SKIP any task present in `logs/parked_dispatches.json` with status parked/resuming (double-drive avoidance, second layer behind the clock rule); delegate agent work only via `bin/agent-dispatch`; queue any needed write as an intent via `bin/queue-intent`; finish with a summary.
- Continuity across cycles: each cycle Reads the previous cycle's log (read allow covers logs/). No in-session memory needed.

### 4.3 Fencing - the crux (guardrails A + E)

Belt-and-suspenders, BOTH of:

**(b) Process-boundary fence on the fallback Atlas itself.** A new top-level block in `cockpit/config/agent-permissions.json`:

```
"fallbackAtlas": {
  "default": {
    "allow": [ <cappedReadOnly.default.allow verbatim: Read, Grep, Glob, Bash(ls/cat/head/tail/wc/pwd/git status/git branch...),
               codegraph explore/search/impact, WebSearch, WebFetch>,
               "Bash($ATLAS_HOME/bin/agent-dispatch *)",
               "Bash($ATLAS_HOME/bin/queue-intent *)" ],
    "deny":  [ <default.deny floor - always applied>, <cappedReadOnly.default.deny (secret reads)>,
               "Task", "Agent", "Workflow", "RemoteTrigger", "Write", "Edit", "NotebookEdit",
               "Bash(git commit*)", "Bash(git push*)", "Bash(git checkout*)", "Bash(git restore*)", "Bash(git reset*)",
               "Bash(curl *)", "Bash(launchctl *)", "Bash(ssh *)", "Bash(claude*)" ]
  }
}
```

Why a NEW block instead of reusing `cappedReadOnly`: the schema's structural invariant is deny-only per-agent overrides (bridge.ts:49-56 and 121-129) - `cappedReadOnly.agents.atlas` could never ADD the two helper allows. A sibling block keeps the invariant intact. `buildGodSettings` (or a sibling pure function) gains a `fallbackAtlas` mode; same pure-function + generated-file pattern, same tests style.

Notes:
- With `--permission-mode default` in headless mode, an unlisted tool already fails closed with no prompt (documented at bridge.ts:498-499). The explicit denies are the belt on top of that closed allow-list, and cover the case of the settings ever being reused interactively.
- Subagent-spawn deny **[VERIFIED empirically, t-248, claude v2.1.201]**: the load-bearing assumption held, WITH corrections now folded in above. Findings: (1) `Task` and `Agent` alias the same in-session spawner and both deny it - but denying `Task` alone is INSUFFICIENT because the **`Workflow`** tool spawns sub-agents via `agent()` and is a separate door (proven: with `Task` denied, a model built a `Workflow` `agent()` script, stopped only by the permission gate, which a fallback config could open). Fence must deny `Task Agent Workflow` (+ `RemoteTrigger` defensively) on BOTH the `--disallowedTools` flag and the settings `deny`. (2) **Bash is the unfixable back door**: any Bash access lets the cycle run `claude -p` to spawn fresh, fully-unfenced agents no tool-deny can touch - hence the explicit `Bash(claude*)` deny above; the closed allow-list already excludes it, this is the belt. (3) settings `permissions.deny` and `--disallowedTools` compose cleanly (denied tool stays denied). S2 re-confirms all of this from INSIDE a real spawned cycle.
- Git mutations are triple-covered: closed allow-list, explicit denies, and (cheap extra belt) the supervisor can export the `cappedGitEnv()` credential fence variables (cappedBuild.ts:194-222) into the cycle env so even a hypothetical escape has no push auth path.
- MCP: same `--mcp-config <generated> --strict-mcp-config` pair as every agent spawn (g-075, bridge.ts:443-449) - ambient claude.ai connectors are physically absent.
- OpenRouter env comes from `resolveGodRoute` with `ANTHROPIC_API_KEY: ""` cleared (modelRouting.ts:144-155), so the fallback can never slip through to the real Anthropic API.

**(a) All agent delegation forced through the fenced cockpit surface.** The ONLY delegation affordance in the allow set is `bin/agent-dispatch` (new, harness-owned):

```
agent-dispatch <agent> <taskId> "<question>"
```

It POSTs `{message, agent, taskId}` to `http://127.0.0.1:8444/api/chat/send` - the existing fenced surface. Because `runtime.json.claude_capped` is true, `resolveGodRoute` resolves every agent to its capped route and `spawnHeadlessDispatch -> runHeadlessDispatch` applies `resolveGodSettingsPath(agent, provider)` => `cappedReadOnly` (or `defer`/`park` per the table). The fallback Atlas cannot reach a agent any other way: raw `curl` is denied, the Agent tool is denied/disallowed, tmux is not in the allow set. So **every downstream action crosses the buildGodSettings boundary** - guardrail A is a property of the environment, not a request.

v1 tightening (guardrail E end-to-end): `agent-dispatch` carries a target-agent allowlist (config-driven, proposed key `fallbackAtlas.dispatchAllowlist` in agent-permissions.json) EXCLUDING the cappedBuild-role agents (hephaestus/asclepius/aphrodite). Even though the cappedBuild path is itself fenced (branch-only + evidence gate + merge intent), v1 keeps the failover strictly read-only END-TO-END: nothing the fallback initiates may mutate a working tree. The v2 slice lifts exactly this restriction (§7). Additionally the helper attaches a marker (`origin: "fallback"`) in the message frame for ledger provenance.

If the cockpit server is down (it is launchd-managed and unaffected by a Claude cap, but can still crash): `agent-dispatch` fails, the cycle degrades to solo read-only research, and the supervisor's next tick health-checks `COCKPIT_URL` and ntfys.

### 4.4 Approval-intent queue (v1 posture)

- **Where:** `data/approvals.json`, the existing store that `ApprovalsView`/RightRail/navBadges already render (precedent: `postMergeReviewIntent`, cappedBuild.ts:284-369, "reuse approvals.json, invent nothing").
- **Shape:** the existing `ApprovalIntent` shape with `kind: "fallback.write-intent"`, `status: "pending"`, `tier: 2`, `tag: "queued-write"`, NO `expiresAt` (must persist for the whole cap window, same rationale as capped.merge-review, cappedBuild.ts:306-308). `spec` carries `{proposal, rationale, taskId, paths[], exactChange}` where `exactChange` is either a unified-diff string or an exact command list - concrete enough to apply without re-deriving intent. `plan` = display PlanItems for the touched paths.
- **How it gets written:** ONLY by `bin/queue-intent` (new, harness-owned): validates shape, caps sizes (proposal/diff length), sanitizes paths for display, then does an atomic read-modify-write append (the writeJsonAtomic tmp+rename pattern, as resume_parked.py:88-99 mirrors it in Python). The model never touches the file: Write/Edit are denied and `data/**` is inside the deny floor. This is the ONE narrow, harness-mediated write affordance of the whole failover, and it appends to a single known file.
- **Review/apply on return:** the user opens Approvals in the cockpit (or reads the morning brief digest line "N fallback intents queued"). For each intent: approve => he applies it himself or hands the spec to the returned full-trust Claude Atlas to execute under normal permissions; reject => status rejected, nothing happens. v1 has NO executor route for this kind - deliberately. The intent is a work order, not a button.

## 5. Guardrails A-H -> mechanism map

| # | Guardrail (Phobos) | Mechanism | Where it lives |
|---|---|---|---|
| A | Mandatory fenced dispatch | Agent tool denied twice (`Task` deny + `--disallowedTools Task`); only delegation affordance = `bin/agent-dispatch` -> POST `/api/chat/send` -> `resolveGodRoute` + `runHeadlessDispatch` -> `resolveGodSettingsPath(agent, provider)` | fallbackAtlas settings block + spawn flags (supervisor); helper `bin/agent-dispatch`; existing route (app/api/chat/send/route.ts:42-79) |
| B | Restart circuit-breaker, hard ceiling, rolling window, fail-closed | Spawn-timestamp windows (4/6h, 10/24h) + crash strikes (exit<60s or nonzero, 3 => trip) + persisted `breaker_tripped` latch cleared only by `atlas fallback reset-breaker`; any state read error = tripped | `scripts/atlas_supervisor.py` + `logs/supervisor_state.json` |
| C | Cap-state confirmation, debounced + runtime.json read directly | Spawn requires runtime.json capped (with until-expiry semantics) AND wall_probe_state.json debounced capped AND probe freshness < 3 intervals. **Blocked by g-104** (wall_probe never reads runtime.json back) and **t-247** (classifier) - both must land first | supervisor tick step 2; scripts/wall_probe.py (fixed) |
| D | Single-driver lock; fallback terminates before primary resumes; no double-drive | `logs/fallback_atlas.lock` O_EXCL {pid,ts}, PID-dead + age stale-steal (pattern: cappedBuild.ts:118-142); clock hard-stop at `claude_capped_until` (kills cycle BEFORE resume_parked's clock-gated replay); brief instructs skipping parked/resuming entries; ledger open-state dedupe as final guard (resume_parked.py:25-27) | supervisor; lock file; fallback brief |
| E | Fallback write scope read-only by default, new flag default off | v1 code path is read-only unconditionally; `runtime.json.fallback_write_enabled: false` added now but READ by nothing in v1 (the v2 slice is the only consumer); `fallback_atlas_enabled: false` gates spawning at all - both fail-closed like `capped_build_enabled` (cappedBuild.ts:64-66) | config/runtime.json + supervisor + (v2) helper/settings selection |
| F | data/** git-op block + snapshot cadence | data/** already in the always-applied default.deny floor (bridge.ts:118-120: "top-level deny set (including data/**) is ALWAYS included"); all git mutation verbs denied + closed allow-list + optional cappedGitEnv credential fence in cycle env; supervisor triggers `snapshot_data.py` before first cycle of each cap window; existing com.atlas.data-snapshot cadence continues | fallbackAtlas settings; supervisor pre-spawn hook |
| G | ntfy every failover event + dead-man heartbeat | ntfy on: failover start, each cycle spawn, breaker trip, lock steal, cockpit-down, kill-switch fired, failover end (reuse wall_probe's `_ntfy_send` pattern). Heartbeat: supervisor writes `logs/supervisor_heartbeat.json` every tick; the INDEPENDENT wall_probe launchd job checks it when capped and ntfys "supervisor dead during cap" if stale > 3 supervisor intervals (mutual watch, no new job). Morning brief digest line via gen_brief | supervisor; scripts/wall_probe.py (small addition); morning brief |
| H | One-command remote kill from phone over Tailscale | `$ATLAS_HOME/bin/atlas fallback kill` (subcommand of the existing `atlas` CLI wall_probe already calls): (1) `launchctl bootout gui/$UID/com.atlas.supervisor`, (2) SIGTERM->SIGKILL the PID in fallback_atlas.lock, (3) set `fallback_atlas_enabled=false` (+ `fallback_write_enabled=false`) in runtime.json, (4) release lock, (5) latch the breaker, (6) ntfy confirmation. Idempotent; every step best-effort-continues so partial state still converges to OFF. From phone: `ssh local-host-ts '$ATLAS_HOME/bin/atlas fallback kill'` | $ATLAS_HOME/bin/atlas |

## 6. Composition with existing fences (never bypassed)

1. **Short-reset park/resume** (b49d84b): untouched and upstream. Short caps never wake the supervisor (tick step 3). Long-cap handback is clock-symmetric with resume_parked.py so the fallback is dead before replays start (§4.1 step 8).
2. **Capped routing + cappedReadOnly/cappedBuild subsets**: every agent the fallback dispatches goes through the same `/api/chat/send` -> `resolveGodRoute` -> `runHeadlessDispatch` path as today, with identical settings generation. The supervisor adds zero new agent-spawn paths.
3. **capped_build_enabled kill-switch**: the supervisor never reads or writes it. v1 additionally excludes build-role agents from `agent-dispatch`, so this switch is not even exercised by failover traffic.
4. **Outward/spend/cross-repo/secret fences**: inherited wholesale - the fallback's allow-list is a subset of cappedReadOnly plus two harness helpers; the default.deny floor (168 rules incl. secrets, data/**) always applies; strict MCP config sheds all connectors.
5. **alerts.ts check-in channel**: fence-breach alerts from agent dispatches keep working (same path); supervisor events go to ntfy directly, morning brief digests.
6. **wall_probe.py**: remains the sole detector. The supervisor is a pure consumer of its state file + runtime.json; the `atlas capped on/off` transition contract (wall_probe.py:289-312) is unchanged.

## 7. The gated write-path follow-on (v2 - a distinct slice, NOT v1 scope creep)

**Unlock criteria (all three, per Phobos):**
1. t-247 proven on a REAL cap: wall_probe state shows a genuine capped transition with a correctly parsed reset stamp from a real wall, not a fixture.
2. Guardrails A-H built AND each one individually evidenced (the S1-S4 evidence checks below, all green).
3. One supervised dry-run: The user watches a full simulated failover end-to-end (S5) and signs off.

**What changes in v2 (and only this):**
- `runtime.json.fallback_write_enabled: true` becomes readable: `agent-dispatch` drops the build-agent exclusion, so the fallback Atlas may dispatch hephaestus/asclepius/aphrodite, whose writes land via the ALREADY-BUILT cappedBuild machinery: branch-only `capped/<taskId>`, credential-fenced env, evidence gate, merge-review intent (bridge.ts:612-742). The fallback Atlas ITSELF stays read-only even in v2 - writes only ever happen through the fenced build agents. This is the cheapest safe write path because it reuses a proven fence instead of granting the orchestrator new powers.
- Both flags (`fallback_atlas_enabled`, `fallback_write_enabled`) stay independently fail-closed; `atlas fallback kill` zeroes both.
- Explicitly NOT in v2 either: fallback Atlas Write/Edit, direct git, auto-applying queued intents, touching `capped_build_enabled`.

## 8. Build slices (each small, provable, ordered)

| Slice | Content | Evidence check (must pass before next slice) |
|---|---|---|
| S0 (deps, separate tasks) | t-247 classifier fix; g-104 self-heal (wall_probe reconciles runtime.json vs its state each tick) | Classifier asserted in evidence_pause_resume.py against real text/JSON wall fixtures, both directions (no false-capped on network errors); manual `atlas capped on` with stale state self-heals within one probe interval |
| S1 | Supervisor skeleton in DRY mode: plist + tick loop (cap confirmation, long-cap gate, arming flag, breaker, lock, heartbeat, ntfy) - logs "would spawn", spawns nothing | Hand-simulate cap (flip runtime.json + fixture state file): would-spawn logged only when ALL gates pass; breaker trips after N simulated spawns and stays tripped across restarts; short-reset cap produces no action; unloading the supervisor while "capped" triggers wall_probe's stale-heartbeat ntfy |
| S2 | Read-only respawn: `fallbackAtlas` schema block + settings generation (pure fn + tests) + `fallback-spawn-config.mjs` + `atlas-fallback` agent def + brief template + real cycle spawn/kill | Empirical denial test from INSIDE a spawned cycle (the cappedGitEnv verification style): Write/Edit denied, `git commit` denied, Agent/Task tool blocked (verify the deniable name here - the load-bearing assumption), secrets unreadable, data/** unwritable; cycle produces a captured log; clock hard-stop kills a running cycle |
| S3 | `bin/agent-dispatch` (allowlist + origin marker) + `bin/queue-intent` (atomic append) + ApprovalsView renders the new kind | From inside a cycle: dispatch hermes -> ledger OPEN/CLOSE shows headless capped dispatch and the generated `agent-permissions.hermes.<provider>.json` was the settings used; dispatch to hephaestus REFUSED by the helper (v1 exclusion); queue-intent lands a well-formed pending intent visible in the cockpit; raw `curl` from the cycle is denied |
| S4 | Kill-switch + heartbeat hardening: `atlas fallback kill` / `reset-breaker`; wall_probe dead-man check; morning-brief digest lines | Fire the kill from the phone over Tailscale mid-simulated-failover: supervisor unloaded, cycle PID dead, flags false, lock gone, breaker latched, ntfy received - all from ONE command; re-run it (idempotence) |
| S5 | Supervised dry-run: manual long cap (`atlas capped on <far-future>`), `fallback_atlas_enabled=true`, the user watches 2-3 cycles end-to-end, then handback at a simulated reset | Cycles ran within breaker limits; intents queued are coherent and applyable; `git status` clean + snapshot diff of data/** clean (no unfenced writes anywhere); handback killed the fallback before any replay; the user signs off => v1 armed for the next REAL cap |
| S6 (gated, later) | Write path per §7 | Own design review + the §7 unlock criteria; not started until a real cap has validated v1 |

Sizing note: S1-S4 are independent of S0 for BUILDING (simulated state), but arming (S5) and any real-world value require S0 landed. Build in parallel if desired; never arm before S0.

## 9. Dependencies (must land before arming)

1. **t-247** (Hephaestus, in-progress): wall_probe classifier detects real walls. Blocks: guardrail C, S5, everything real.
2. **g-104**: wall_probe self-heals runtime.json divergence (currently transitions off its own state file only, wall_probe.py:342-349). Blocks: guardrail C's two-source agreement being meaningful; stuck-flag failure mode (Phobos #3).
3. **`atlas` routing entry decision** (the user sign-off): add `"atlas": {normal: claude/opus, capped: openrouter/minimax-m3}` to config/model-routing.json so the orchestrator's fallback route is explicit and never the local-8B table default. Cost note: paid OpenRouter credits burn per cycle; the breaker + `--max-turns` bound it, but the cadence/ceilings in §4.1 are the spend knob - review them together.
4. **Task-tool denial verification** (S2 evidence): the mechanism assumption behind guardrail A's first belt.
5. **`claude` CLI flag check**: `--disallowedTools` and `--max-turns` exist on the installed CLI version (verify at S2; if either is absent, the settings deny + closed allow-list remain the fence and cycle bounding falls to the process timeout).

## 10. Open questions + assumptions (could not be resolved from code)

1. **Cockpit visibility of the failover** (nice-to-have): should cycles append feed/ledger records via a third helper (`bin/cycle-report`) so the Reports/feed surfaces show failover activity, or is the morning-brief digest + logs/fallback_cycles/ enough for v1? My lean: digest + logs for v1; a ledger record per cycle is a cheap S3 add-on if wanted.
2. **Cycle cadence / turn budget / breaker ceilings** (30 min, 40 turns, 4/6h + 10/24h) are proposals, not measurements. Tune at review against OpenRouter spend tolerance.
3. **Interactive fallback variant**: if the user wants to TALK to the fallback (chat/cockpit chat) during a cap, that is a different runtime shape (long-lived session) with the same fences - explicitly out of v1, noted so it isn't rediscovered as scope creep.
4. **Does an `atlas` agent def exist** for `--agent`? The design assumes a NEW `atlas-fallback` def regardless (trimmed charter); confirm naming/location conventions with the agent-def layout at S2.
5. **Ollama as secondary fallback**: if OpenRouter is unreachable (network) the design does NOT fall further to local qwen3:8b for the ORCHESTRATOR (proven inadequate); the supervisor just ntfys and waits. Individual agent dispatches may still route local per the table. Confirm this is acceptable.
6. **maxAge for an open-ended cap** (`until == null`): cycles continue on cadence until probe-confirmed clear or breaker ceiling. The 24h ceiling is the implicit maxAge; confirm that is the intended behavior for a multi-day weekly wall (it means at most 10 cycles/day, indefinitely, while genuinely capped and armed).

## 11. Threat recap vs Phobos's ranked failure modes

1. Unfenced fallback Atlas -> killed by §4.3 (a)+(b): fences at BOTH the fallback's own process boundary and the only delegation surface.
2. Weak-model autonomy with writes -> no write affordance exists in v1; the single mediated write (queue-intent) appends validated JSON to one file via harness code.
3. Wrong/hallucinated cap state + stuck flag + double-drive -> C (two sources + freshness, gated on g-104/t-247) + D (lock + clock-symmetric handback) + long-cap gate.
4. Respawn storm -> pulsed one-shot cycles (no KeepAlive anywhere) + B's ceilings/strikes/latch.
5. State-handoff corruption -> handoff is READ-only (tasks.json/ledger/logs); the only failover-written stores are supervisor-owned logs/ files and the validated intent append; pre-failover snapshot bounds the blast radius.
6. Slow kill -> H is one idempotent command reachable from the phone; E's flags are checked every tick, so a flip takes effect within one interval even without H.

