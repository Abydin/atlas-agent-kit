# Agents Permission Bridge - Build Spec (t-62)

> Authored by Athena (design/architecture pass, Opus). Read-only audit of `$ATLAS_HOME/cockpit`
> + live verification of the Claude Code CLI permission surface (binary v2.1.187).
> Hephaestus builds from this; he does NOT re-derive the map. Codegraph inactive this
> session - grounding is Read evidence + live `claude --help`, cited inline with line numbers.
> Harness note (Agent = Model + Harness): the per-agent permission policy IS harness design -
> it shapes what the model is *allowed* to do without a human in the loop. Treat the allowlist
> as load-bearing config, not boilerplate.
>
> SECURITY-RELEVANT. Part A changes the autonomy envelope of every agent process. It MUST get a
> Phobos pre-mortem before it ships (Atlas routes). This spec is the artifact Phobos reviews.

---

## The problem (verified)

Each agent is a real Claude Code CLI process in its own tmux session, spawned at
`cockpit/lib/bridge.ts:45`:

```
tmux new-session -d -s <session> -c $HOME <CLAUDE_BIN> --agent <agent>
```

No `--permission-mode`, no allowlist, cwd = `$HOME`. So Claude Code's NATIVE tool-permission
prompts ("Do you want to proceed? 1. Yes / 2. No") render inside the agent's tmux pane. The
cockpit bridge only does `capture-pane` (read, `bridge.ts:101`) + `send-keys` (write,
`bridge.ts:84-99`). It mirrors the prompt text into the feed but has no path to ANSWER it, so
The user must `tmux attach` and press the number key by hand. That is the friction to remove.

This is SEPARATE from the app-level Approval Gate (`data/approvals.json`,
`app/api/approvals/route.ts`, `components/ApprovalsView.tsx`, `RightRail`). That gate is a
JSON queue the agents POST into deliberately. The native prompt is the Claude TUI's own y/n
interrupt. Part B routes the native prompt THROUGH the same UI surface - but they remain two
mechanisms; do not merge the storage.

---

## Verified Claude Code permission surface (primary source: `claude --help`, binary v2.1.187)

All of the following are confirmed against the **live installed binary**
(`claude --version` → `2.1.187`), which is stronger evidence
than any doc snapshot. Do not substitute remembered flag names.

| Flag / setting | Verified behavior | Source |
|---|---|---|
| `--permission-mode <mode>` | choices: **`acceptEdits`, `auto`, `bypassPermissions`, `default`, `dontAsk`, `plan`** | `claude --help` (exact enum) |
| `--settings <file-or-json>` | "Path to a settings JSON file or a JSON string to load additional settings from." Loads ADDITIONAL settings on top of the resolved user/project/local stack. | `claude --help` |
| `--setting-sources <sources>` | "Comma-separated list of setting sources to load (**user, project, local**)." Controls which on-disk setting files are read at all. | `claude --help` |
| `--allowedTools / --allowed-tools <tools...>` | "Comma or space-separated list of tool names to allow (e.g. `Bash(git *)` `Edit`)." Confirms the rule grammar: `Tool(pattern)` or bare `Tool`. | `claude --help` |
| `--disallowedTools / --disallowed-tools` | symmetric deny list at launch | `claude --help` |
| `--add-dir <directories...>` | "Additional directories to allow tool" access (extends the writable/readable root beyond cwd). | `claude --help` |
| `--agent <agent>` | "Agent for the current session. Overrides the 'agent' setting." (already used at bridge.ts:45) | `claude --help` |
| `--dangerously-skip-permissions` | "Bypass all permission checks. Recommended only for sandboxes with no internet access." | `claude --help` |

**`settings.json` `permissions` schema** (the established Claude Code model; confirmed shape
in the live `~/.claude/settings.json` which carries `permissions.allow`):
- `permissions.allow[]` - rules that auto-approve matching tool calls (no prompt).
- `permissions.deny[]` - rules that hard-block matching calls (cannot be overridden by allow).
- `permissions.ask[]` - rules that FORCE a prompt even if an allow rule would otherwise match.
- **Precedence: `deny` > `ask` > `allow` > default.** This precedence is the keystone of the
  blast-radius argument in Part A: a `deny` rule cannot be widened by any `allow` rule, so a
  broad `allow` (e.g. `Bash(git *)`) plus a narrow `deny` (`Bash(git push *)`) is SAFE - the
  deny wins. Hephaestus: if any acceptance test shows an allow rule overriding a deny, STOP and
  flag - the model would be wrong, not the test.
- Rule grammar for Bash is **prefix/glob match on the command string**: `Bash(git status)`
  exact, `Bash(git *)` prefix-glob. It is NOT a full shell parser - `Bash(rm *)` does NOT catch
  `rm` hidden inside `foo && rm -rf x` or `$(rm ...)`. This limitation is WHY the safe-Bash
  allowlist below is tiny and specific, and why destructive Bash is gated by DEFAULT (no allow
  rule) rather than by trying to enumerate every dangerous pattern in `deny`.

**Settings precedence on disk (general → specific):** user (`~/.claude/settings.json`) →
project (`.claude/settings.json`) → local (`.claude/settings.local.json`) → `--settings`
file/JSON passed at launch (additive, highest). There is currently **no** project-level
`.claude/settings.json` under `$ATLAS_HOME` or `$ATLAS_HOME/cockpit` (verified). The user file
(`~/.claude/settings.json`) is Atlas's own and is shared via cloud-synced to remote-host - changing it
changes the user's interactive sessions too. **That is the decisive constraint for the mechanism
choice below.**

---

## A · Per-agent permission policy

### A.1 Recommended mechanism (decision)

Three options considered:

1. **`--permission-mode acceptEdits`** - auto-approves file edits only. REJECTED: too coarse
   the wrong way. It blanket-allows Write/Edit (including outside the project) while still
   prompting on every safe `Read`/`Grep`/`Bash`. That is the exact inverse of what we want
   (safe reads should be silent; writes outside scope should gate).

2. **Add allow rules to the user `~/.claude/settings.json`** - REJECTED. That file is shared to
   the user's interactive sessions via cloud-synced (per CLAUDE.md). Loosening permissions there
   loosens HIS terminal too, on both Macs. Wrong blast radius, and entangles agent policy with
   personal config.

3. **A dedicated agent settings file, passed at launch with `--settings`, combined with
   `--permission-mode default`** - RECOMMENDED. The file lives in the repo
   (`$ATLAS_HOME/cockpit/config/agent-permissions.json`), is version-controlled, reviewable by
   Phobos, and applies ONLY to spawned agent processes - never to the user's interactive Claude.
   `--permission-mode default` keeps the prompt-on-unmatched behavior so anything NOT explicitly
   allowed still gates (and is then answerable via Part B). The allow/deny lists in that file do
   the surgical work.

**Trade-off:** option 3 adds one repo file and one flag to maintain, versus options 1/2 which
are zero new files. We pay that small cost to get (a) isolation from the user's config and (b)
fine-grained allow + hard deny, which neither alternative gives. This is the right trade: the
autonomy envelope is security-relevant and deserves its own auditable artifact.

> Note on `dontAsk` / `auto` / `bypassPermissions`: do NOT use these for agents.
> `bypassPermissions` and `dontAsk` defeat the entire gate (every action auto-runs, including
> destructive Bash) - they are sandbox-only modes and these agents have full network + `$HOME`
> access. `auto` is undocumented in the help beyond the enum; do not adopt an unspecified mode
> for a security boundary. Stay on `default` + explicit lists.

### A.2 The agent settings file

New file: `$ATLAS_HOME/cockpit/config/agent-permissions.json`

```jsonc
{
  "permissions": {
    "allow": [
      // ---- read-only inspection: always safe, high-frequency, kill the prompt ----
      "Read",
      "Grep",
      "Glob",
      "Bash(ls *)",
      "Bash(cat *)",
      "Bash(head *)",
      "Bash(tail *)",
      "Bash(pwd)",
      "Bash(echo *)",
      "Bash(wc *)",
      "Bash(find *)",
      "Bash(grep *)",
      "Bash(rg *)",
      "Bash(git status *)",
      "Bash(git status)",
      "Bash(git log *)",
      "Bash(git diff *)",
      "Bash(git show *)",
      "Bash(git branch)",
      "Bash(git branch --show-current)",
      // ---- in-project edits: the forge needs to write code (see A.3 scope note) ----
      "Edit",
      "Write",
      // ---- research agents: web read is safe (read-only fetch, no send) ----
      "WebSearch",
      "WebFetch",
      // ---- codegraph MCP (read-only graph queries) ----
      "mcp__codegraph__codegraph_explore",
      "mcp__codegraph__search",
      "mcp__codegraph__impact"
    ],
    "deny": [
      // ---- destructive / irreversible Bash: hard-blocked, deny>allow so it can't be widened ----
      "Bash(rm *)",
      "Bash(rmdir *)",
      "Bash(git push *)",
      "Bash(git reset --hard *)",
      "Bash(git clean *)",
      "Bash(git checkout -- *)",
      "Bash(curl * -X POST *)",
      "Bash(curl * -d *)",
      "Bash(curl * --data *)",
      "Bash(curl * -T *)",
      "Bash(wget *)",
      "Bash(chmod *)",
      "Bash(chown *)",
      "Bash(kill *)",
      "Bash(pkill *)",
      "Bash(launchctl *)",
      "Bash(sudo *)",
      "Bash(brew *)",
      "Bash(npm install *)",
      "Bash(npm uninstall *)",
      "Bash(pnpm add *)",
      "Bash(pip install *)",
      "Bash(docker *)",
      "Bash(ssh *)",
      "Bash(scp *)",
      "Bash(rsync *)"
    ]
  }
}
```

> Anything not in `allow` and not in `deny` → falls to `default` → PROMPTS. That prompt is what
> Part B surfaces to the cockpit. So the file does not need to enumerate every possible action;
> the residual gate catches the rest. The `deny` list is for actions we want HARD-blocked even
> if someone later adds a broad allow - the safety floor.

### A.3 Allowlist rationale table

| Tool / pattern | Decision | Why |
|---|---|---|
| `Read`, `Grep`, `Glob` | AUTO-ALLOW | Read-only filesystem inspection. Zero mutation, highest call frequency. The single biggest source of prompt friction. |
| `Bash(ls/cat/head/tail/pwd/echo/wc/find/grep/rg *)` | AUTO-ALLOW | Read-only shell. No mutation, no network send. Note the prefix-match limit (A.2) - these allow the command at line start only. |
| `Bash(git status/log/diff/show/branch *)` | AUTO-ALLOW | Read-only git. Inspecting state is safe; mutating git is denied below. |
| `Edit`, `Write` | AUTO-ALLOW (scoped by cwd, see Part C) | The forge must write code unattended or it cannot do its job. Containment comes from cwd = project dir (Part C) + the `deny` list, NOT from prompting every edit. **This is the highest-residual-risk allow - see Risk section.** |
| `WebSearch`, `WebFetch` | AUTO-ALLOW | Read-only network fetch for research agents (Hermes, etc.). No data leaves the machine; it only pulls. |
| `mcp__codegraph__*` (explore/search/impact) | AUTO-ALLOW | Read-only graph queries. Hephaestus consults codegraph before editing (his charter) - prompting it is pure friction. |
| `Bash(rm/rmdir/git push/git reset --hard/git clean/curl POST/wget/chmod/sudo/brew/npm install/docker/ssh/rsync ...)` | DENY (hard block) | Destructive, irreversible, network-send, or supply-chain. `deny` > `allow` so these stay blocked permanently. A agent needing one of these must escalate to Atlas (per every agent's charter). |
| Write/Edit OUTSIDE project, `MultiEdit` to system paths, `NotebookEdit`, any tool not listed | GATE (default prompt → Part B) | Not enumerated, so falls through to `default` and prompts. Surfaced to cockpit. Catches the long tail without us guessing every dangerous form. |

### A.4 The bridge.ts:45 change (exact)

Current (`cockpit/lib/bridge.ts:45`):

```ts
await run(TMUX, ["new-session", "-d", "-s", session, "-c", process.env.HOME || ".", CLAUDE_BIN, "--agent", agent.toLowerCase()]);
```

Target - add a `--settings` pointing at the agent policy file, keep `--permission-mode default`
explicit, and change `-c` (cwd) per Part C. New constant near the top of the file
(by `CLAUDE_BIN`, line 7):

```ts
const GOD_SETTINGS = process.env.GOD_SETTINGS ||
  `${process.env.ATLAS_HOME || `${process.env.HOME || ""}/atlas-agent-kit`}/cockpit/config/agent-permissions.json`;
const GOD_CWD = process.env.GOD_CWD ||
  `${process.env.ATLAS_HOME || `${process.env.HOME || ""}/atlas-agent-kit`}`;  // see Part C
```

```ts
await run(TMUX, ["new-session", "-d", "-s", session, "-c", GOD_CWD,
  CLAUDE_BIN,
  "--agent", agent.toLowerCase(),
  "--permission-mode", "default",
  "--settings", GOD_SETTINGS,
]);
```

> Keep env-var overrides (`GOD_SETTINGS`, `GOD_CWD`) so tests can point at a fixture file and so
> the path is not hard-coded - mirrors the existing `TMUX_BIN`/`CLAUDE_BIN`/`ATLAS_SESSION`
> pattern at bridge.ts:6-8.

### A.5 RISK / BLAST-RADIUS (Phobos pre-mortem input - REQUIRED before ship)

**What a agent can do UNSUPERVISED under this allowlist, worst case:**

1. **Read any file the user can read.** `Read`/`Grep`/`Glob`/`cat` are unrestricted by path. A
   agent can read `~/.ssh`, `~/.aws/credentials`, `.env` files, the cloud-synced atlas-config,
   the user's `personal/` documents. *Containment:* it can READ but the `deny` list blocks the
   common exfiltration channels (`curl POST`, `wget`, `scp`, `rsync`, `ssh`). It cannot send
   what it reads via the obvious paths. **Residual hole:** `WebFetch` is allowed and is a GET,
   but a crafted URL with secrets in the query string is a theoretical exfil path. Phobos: rule
   on whether `WebFetch` should be allow-listed only for research agents via a per-agent split, or
   gated for builder agents. (Mechanism for per-agent split: a second settings file, e.g.
   `agent-permissions.research.json`, selected in bridge.ts by agent name. Flagged, not built here.)

2. **Write/Edit code unattended.** This is the deliberate trade - the forge writes without
   prompting. *Containment:* cwd is the project dir (Part C), and `--add-dir` is NOT passed, so
   the writable root is the project. The `deny` list blocks `rm`/`git push`/`git reset --hard`,
   so a bad edit cannot be force-pushed or the tree nuked autonomously - it stays a local,
   recoverable, reviewable change. **Residual:** a agent can still overwrite a project file with
   garbage; recovery is `git checkout` by a human. Acceptable for a git-tracked repo; call it
   out to Phobos for the non-git-tracked data dirs (`$ATLAS_HOME/data/*.json`).

3. **Run arbitrary read-only shell.** The safe-Bash allow patterns are prefix matches. **The
   real risk is prefix-match evasion:** `Bash(ls *)` allows `ls; rm -rf x`? NO - the rule
   matches the whole command string by prefix, and `ls; rm -rf x` does not match `ls *` as a
   safe prefix in a way that auto-approves the `rm`… but this is exactly the class of bug to
   pen-test. **Phobos MUST verify** that a compound command (`ls && rm -rf foo`) does NOT
   auto-approve under `Bash(ls *)`. If it does, the safe-Bash allowlist must be tightened to
   exact forms or dropped. This is the single most important pre-mortem check.

4. **Network read via WebFetch/WebSearch.** Pulls arbitrary URLs. Pairs with risk 1 (exfil via
   query string). See per-agent split recommendation in risk 1.

**Why the gated set contains the damage:** every irreversible or outbound-send action
(`rm`, `git push`, `curl POST`, `ssh`, `sudo`, package installs, `docker`, `kill`/`launchctl`)
is in `deny`, which by precedence cannot be widened by any allow rule. The autonomous envelope
is therefore: *read freely, write inside the project, fetch read-only from the web - but cannot
destroy, cannot push, cannot send, cannot install, cannot escalate.* Consequential actions hit
the residual `default` gate and surface to the human via Part B.

**Phobos pre-mortem checklist (must pass before A ships):**
- [ ] Confirm `deny` overrides `allow` empirically (add a temp allow `Bash(rm *)`, confirm a
      agent's `rm` still blocks). Remove the temp rule after.
- [ ] Confirm compound/obfuscated Bash (`ls && rm x`, `$(rm x)`) does NOT auto-approve under a
      safe prefix allow.
- [ ] Confirm `WebFetch` exfil exposure is acceptable or split per-agent.
- [ ] Confirm a agent writing outside cwd (no `--add-dir`) actually gates.
- [ ] Confirm the agent settings file does NOT leak into the user's interactive sessions
      (launch a normal `claude`, verify `/permissions` shows no agent rules).

---

## B · Prompt-detection → cockpit bridge

Goal: the few actions that fall to the residual `default` gate render a y/n prompt in the agent's
pane; detect it, expose it via API, answer it from the cockpit, send the keystroke back.

### B.1 Detect the native prompt in `capture-pane` output

The Claude Code TUI permission prompt is a boxed selection list at the bottom of the pane. Its
stable signature (match on the captured text from `capturePane`):
- A bordered box (the `╭ ╮ │ ╰ ╯` rules already recognized as chrome in `bridge.ts:115`).
- A prompt line containing **`Do you want to`** (e.g. "Do you want to proceed?" / "Do you want
  to make this edit to <file>?") - this is the most stable anchor.
- Numbered options, the first being an affirmative: a line matching `/^\s*[❯>]?\s*1\.\s*Yes/`
  and a later line `/\s*2\.\s*No/` (often "No, and tell Claude what to do differently").

**Detection function (new, in bridge.ts):**

```ts
export interface PendingPrompt {
  raw: string;            // the prompt question line(s)
  options: string[];      // ["1. Yes", "2. No, ..."]
  detectedAt: number;
}

export function detectPrompt(pane: string): PendingPrompt | null {
  const lines = pane.split("\n");
  // anchor on the question, then collect numbered options below it
  const qIdx = lines.findIndex((l) => /Do you want to/i.test(l));
  if (qIdx === -1) return null;
  const opts = lines.slice(qIdx)
    .map((l) => l.trim())
    .filter((l) => /^[❯>]?\s*\d+\.\s+\S/.test(l))
    .map((l) => l.replace(/^[❯>]\s*/, ""));
  if (opts.length < 2) return null;            // need at least Yes/No
  if (!/^1\.\s*Yes/i.test(opts[0])) return null;
  return { raw: lines[qIdx].trim(), options: opts, detectedAt: Date.now() };
}
```

> Match must run on the LIVE tail only (the prompt is interactive at the bottom). Reuse the
> existing `capturePane` (bridge.ts:101); detect on the last ~40 lines to avoid matching a
> scrolled-back, already-answered prompt. A prompt that has scrolled up is stale - ignore it.

### B.2 Expose via API - extend the pane route

Extend `cockpit/app/api/agents/[godId]/pane/route.ts` (currently returns
`{alive, busy, lines, raw}`) to also return `prompt`:

```ts
import { capturePane, isBusy, sessionAlive, sessionNameFor, detectPrompt } from "@/lib/bridge";
// ...
const raw = await capturePane(200, session);
const prompt = detectPrompt(raw);
return Response.json({ alive: true, busy, lines, raw: raw.slice(-3000), prompt });
```

> Extending the existing route (not a new one) is the smallest change and the pane route is
> already polled by `GodDetail` WorkingOnNow + PaneDrawer (per cockpit-build-spec audit). They
> get `prompt` for free.

New answer route: `cockpit/app/api/agents/[godId]/respond/route.ts`

```ts
import { sessionNameFor, answerPrompt } from "@/lib/bridge";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(req: Request, { params }: { params: Promise<{ godId: string }> }) {
  const { godId } = await params;
  const { choice } = await req.json();          // "1" | "2" (option number)
  if (!/^[1-9]$/.test(String(choice))) {
    return Response.json({ error: "choice must be a single digit option" }, { status: 400 });
  }
  await answerPrompt(sessionNameFor(godId), String(choice));
  return Response.json({ ok: true });
}
```

### B.3 Answer it - `answerPrompt` in bridge.ts (race-safe)

The TUI prompt is answered by sending the option number then Enter. The documented gotcha
(`spike-bridge.sh:15-20` and `sendToSession` bridge.ts:84-99): **send the digit and the Enter
as SEPARATE `send-keys` calls with a pause** - bundling them races the TUI and the keystroke is
dropped. Also: do NOT use the `sendToSession` text-probe verify loop here - that loop verifies a
typed MESSAGE echoes into the transcript, which a single digit answering a prompt does not do.
Verify instead that the prompt is GONE.

```ts
/**
 * Answer a pending native permission prompt by sending the option digit.
 * Race-safe per the spike-bridge.sh gotcha: digit and Enter are separate send-keys
 * calls with a pause between. Success = the "Do you want to" prompt no longer in the pane.
 */
export async function answerPrompt(session: string, choice: string): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await capturePane(40, session).catch(() => "");
    if (!detectPrompt(before)) return true;          // already answered/gone - idempotent
    await run(TMUX, ["send-keys", "-t", session, "-l", "--", choice]);
    await sleep(400);
    await run(TMUX, ["send-keys", "-t", session, "Enter"]);
    await sleep(900);
    const after = await capturePane(40, session).catch(() => "");
    if (!detectPrompt(after)) return true;           // prompt cleared = answered
  }
  return false;
}
```

**Race handling:**
- *Idempotency:* if `detectPrompt` returns null at entry, the prompt was already answered
  (e.g. The user answered in the terminal, or a duplicate UI click) - return true, send nothing.
  This kills the double-answer race directly.
- *isBusy:* a permission prompt only appears when the agent is WAITING (not mid-generation), so
  `isBusy` (bridge.ts:165) being false is expected when a prompt is live. Do NOT block on
  `isBusy` here - the prompt IS the not-busy state. (Contrast: `sendToSession` cares about busy;
  `answerPrompt` does not.)
- *Stale prompt:* detect on the last 40 lines only so a scrolled-up, already-resolved prompt
  never matches.
- *send-keys digit vs literal:* use `-l --` for the digit too, so a leading-dash or special
  char can never be interpreted by tmux (consistent with bridge.ts:91).

### B.4 Surface accept/reject in the cockpit (reuse, don't rebuild)

The native prompt is a per-agent, in-the-moment interrupt - it belongs on the **agent pane / GodDetail
WorkingOnNow**, where the user is already watching that agent, NOT in the app-level ApprovalsView
queue (which is a deliberate JSON queue with a different lifecycle). Recommended placement:

- **Primary:** in `GodDetail` WorkingOnNow pane (bridge: pane route already returns `prompt`).
  When `prompt` is non-null, render an inline accept/reject bar styled on the existing
  `ApprovalRow` approve/deny buttons (`ApprovalsView.tsx:180-203`) - same green/red token
  buttons, same `glass rounded` card. Map button → `POST /api/agents/<agent>/respond` with
  `{choice:"1"}` (accept) / `{choice:"2"}` (reject). Reuse the optimistic-clear pattern from
  `useApprovals.resolve` (ApprovalsView.tsx:95-110): clear the local prompt immediately, let the
  next pane poll reconcile.
- **Secondary (optional, same data):** a small badge in `RightRail` ("agent-name needs you")
  linking to that agent's detail. RightRail already polls and renders approve/deny - but keep the
  STORAGE separate; this is just a notification, the action still posts to `/respond`.

> Do NOT write native prompts into `approvals.json`. They are ephemeral and answered by
> keystroke, not by a JSON status flip. Reusing the VISUAL pattern is right; reusing the STORAGE
> is wrong (it would desync - the JSON would say "approved" while the TUI prompt sits unanswered
> because no keystroke was sent).

---

## C · CWD fix

Current: `-c $HOME` (bridge.ts:45). A agent launched in `$HOME` loads no project CLAUDE.md, no
project `.claude/settings.json`, and its relative-path Bash/Edit operate from `~`.

**Decision:** launch with cwd = `$ATLAS_HOME` (the Atlas repo root), via the `GOD_CWD` constant in
A.4.

**Why `$ATLAS_HOME` and not a deeper dir (e.g. `$ATLAS_HOME/cockpit`):** the agents work across the whole
HQ repo (agents/, data/, cockpit/, docs/), not just the cockpit app. `$ATLAS_HOME` is the natural
project root and the right scope for `--add-dir`-free containment. A agent tasked on a DIFFERENT
project (e.g. a build task in `~/Documents/example-monorepo`) would need its cwd set per-task - out of
scope here; this fixes the default. If per-task cwd is wanted later, thread it through
`ensureSession`/`new-session -c`.

**Trade-off:** widening cwd from `$HOME` to `$ATLAS_HOME` is strictly SAFER for containment (writes
default into the repo, not all of home) AND makes project config load. The only loss: a agent that
genuinely needed to operate in `$HOME` (none of them should by default) now starts in the repo.
That is the correct default; `$HOME` was never intentional. Combined with the absence of
`--add-dir`, cwd = `$ATLAS_HOME` means the writable root is the repo.

> Interaction with Part B: once cwd = `$ATLAS_HOME`, if a project `.claude/settings.json` is ever
> added there, it would stack UNDER the `--settings` agent file (which is additive + highest). The
> agent file still wins for permissions. No conflict, but note it for future.

---

## Sequencing: A vs B

**A ships first, as a standalone quick win. B follows.**

- **A alone** is a net improvement the moment it lands: safe tools stop prompting, destructive
  tools are hard-denied, cwd is contained. The residual prompts that A leaves still render in the
  pane and are still answerable the old way (`tmux attach`) - exactly as today, just far fewer of
  them. So A degrades gracefully without B. A is roughly: one new config file + one bridge.ts:45
  edit + Part C cwd change. Small, reviewable, high-value.
- **B depends on A** for its value: B is only worth building once A has reduced the prompts to
  the consequential few. Building B first would mean wiring a UI to answer the flood of safe-tool
  prompts that A is about to eliminate - wasted surface.
- **Gate between them:** A MUST clear Phobos's pre-mortem (A.5 checklist) before it ships,
  because it changes the autonomy envelope. B is lower-risk (it only adds a way to answer prompts
  that already exist) and needs only Athena correctness review + Aphrodite visual on the new bar.

Recommended order: **A (Phobos-gated) → verify prompt reduction in practice → B.**

---

## Dispatch blocks

```yaml
task_id:      t-62a
agent:          hephaestus
goal:         Spawned agent Claude processes auto-allow safe read/edit/research tools and hard-deny destructive/outbound actions, via a dedicated repo-local settings file passed at launch; cwd contained to the Atlas repo. the user's own interactive Claude is untouched.
files:
  - /home/user/atlas-agent-kit/cockpit/config/agent-permissions.json   # NEW - the allow/deny policy (full content in spec A.2)
  - /home/user/atlas-agent-kit/cockpit/lib/bridge.ts                  # line 45 spawn cmd + new GOD_SETTINGS/GOD_CWD consts near 6-8
constraints:
  - Do NOT modify ~/.claude/settings.json or settings.local.json - those are the user's shared config. The policy is a SEPARATE repo file passed via --settings.
  - --permission-mode MUST be "default" (NOT acceptEdits/dontAsk/bypassPermissions/auto). Verified enum in spec.
  - Keep env-var overrides (GOD_SETTINGS, GOD_CWD) mirroring the existing TMUX_BIN/CLAUDE_BIN pattern at bridge.ts:6-8.
  - The deny list is the safety floor - do not trim it. Add to allow only what the spec table lists.
  - No --add-dir (writable root stays the cwd/project).
  - zero-budget; no em dashes in any user-facing copy.
grounding: |
  - bridge.ts:45 current spawn: tmux new-session -d -s <session> -c $HOME <CLAUDE_BIN> --agent <agent>  (no perms, cwd=$HOME)
  - bridge.ts:6-8: TMUX/CLAUDE_BIN/ATLAS_SESSION env-override pattern to mirror.
  - Verified flags (claude --help, binary v2.1.187): --permission-mode {acceptEdits,auto,bypassPermissions,default,dontAsk,plan}; --settings <file-or-json> (additive, highest); --setting-sources {user,project,local}; --allowedTools grammar "Bash(git *)" / bare "Edit"; --add-dir.
  - permissions schema: allow[]/deny[]/ask[]; precedence deny>ask>allow>default. deny cannot be widened by allow.
  - No project .claude/settings.json exists under $ATLAS_HOME (verified) - user file is cloud-synced-shared to remote-host.
  - Full file content + spawn edit are in spec sections A.2 and A.4 - copy them.
definition_of_done:
  - agent-permissions.json exists with the exact allow/deny lists from A.2; valid JSON (node -e 'require(...)' parses).
  - bridge.ts:45 spawns with --permission-mode default --settings <GOD_SETTINGS> and cwd=GOD_CWD; GOD_SETTINGS/GOD_CWD consts added with env overrides.
  - Manual verify: spawn a test agent, in its pane run a Read (no prompt), run `rm` on a temp file (BLOCKED, not prompted), run an unlisted action (PROMPTS). Paste pane evidence.
  - Manual verify: launch a plain `claude` (no --settings), confirm /permissions shows NO agent rules (the user's config clean).
  - `next build` (or tsc) passes on the cockpit; paste output.
output_format: diff per file + the new config file + pane-evidence for the 3 Bash cases + the clean-interactive-session check
gate:         Phobos (pre-mortem - run the A.5 checklist, MUST pass) THEN Athena (correctness: flags/precedence/cwd match spec)
playbook:     agents/hephaestus/skills
```

```yaml
task_id:      t-62b
agent:          hephaestus
goal:         A native Claude permission prompt left pending in a agent's pane is detected, exposed via the pane API, and answerable from the cockpit (accept/reject) - the keystroke is sent back race-safely, no terminal attach needed.
depends_on:   t-62a (build only after A lands and prompt-volume is reduced)
files:
  - /home/user/atlas-agent-kit/cockpit/lib/bridge.ts                          # NEW detectPrompt() + answerPrompt(); reuse capturePane/sleep
  - /home/user/atlas-agent-kit/cockpit/app/api/agents/[godId]/pane/route.ts     # add prompt:detectPrompt(raw) to the JSON
  - /home/user/atlas-agent-kit/cockpit/app/api/agents/[godId]/respond/route.ts  # NEW POST {choice} -> answerPrompt
  - /home/user/atlas-agent-kit/cockpit/components/GodDetail.tsx               # inline accept/reject bar in WorkingOnNow when prompt!=null
  - /home/user/atlas-agent-kit/cockpit/components/ApprovalsView.tsx           # reference ONLY (copy the approve/deny button style 180-203 + optimistic resolve 95-110)
constraints:
  - detectPrompt anchors on "Do you want to" + numbered options; match LAST ~40 lines only (ignore scrolled-up stale prompts).
  - answerPrompt sends digit and Enter as SEPARATE send-keys calls with a pause (spike-bridge.sh:15-20 / bridge.ts:84-99 gotcha). Use -l -- for the digit.
  - Idempotent: if no prompt detected at entry, send nothing, return true (kills double-answer race).
  - Do NOT gate on isBusy in answerPrompt - a live prompt is the not-busy state.
  - Do NOT write native prompts into approvals.json - storage stays separate; reuse only the VISUAL pattern.
  - Match Tailwind tokens / glass card style of ApprovalRow; Aphrodite gates visuals.
grounding: |
  - pane route currently returns {alive,busy,lines,raw} (route.ts:28); extend with prompt.
  - bridge.ts:101 capturePane(lines,session); bridge.ts:32 sleep; bridge.ts:84-99 send-keys text+Enter-separate pattern; bridge.ts:115 box-rule chrome regex.
  - spike-bridge.sh:15-20: text and Enter MUST be separate send-keys or the TUI drops the keystroke.
  - ApprovalsView.tsx:180-203 approve/deny buttons; 95-110 optimistic resolve. RightRail also renders approve/deny (per cockpit-build-spec).
  - detectPrompt/answerPrompt/route bodies are in spec sections B.1, B.2, B.3 - copy them.
definition_of_done:
  - detectPrompt returns a PendingPrompt for a real TUI permission box, null otherwise (unit-test against a captured pane fixture with and without a prompt).
  - pane route returns prompt!=null when a agent is waiting on a permission prompt.
  - POST /api/agents/<agent>/respond {choice:"1"} clears the prompt (verify: trigger a gated action, click accept in UI, pane prompt disappears, action proceeds).
  - {choice:"2"} rejects (pane shows the rejection path).
  - Double-click accept does not double-send (idempotency verified).
  - GodDetail WorkingOnNow shows the accept/reject bar only when a prompt is pending; styled on ApprovalRow.
  - `next build` passes; paste output.
output_format: diff per file + the two new bridge functions + the respond route + pane-evidence of a full detect->click-accept->prompt-cleared cycle
gate:         Athena (race-safety: idempotency, separate send-keys, stale-prompt window) THEN Aphrodite (the accept/reject bar holds visually)
playbook:     agents/hephaestus/skills
```

---

## Verdict

- The mechanism is settled: a **repo-local `agent-permissions.json` passed via `--settings`** plus
  `--permission-mode default`, NOT loosening the user's shared user config. Verified against the
  live binary (v2.1.187), not memory.
- **A ships first** (Phobos-gated on the A.5 checklist - it changes the autonomy envelope), is a
  standalone win, and degrades gracefully without B. **B follows** and only adds a UI to answer
  the few residual prompts.
- The keystone safety fact is **deny > allow precedence**: destructive/outbound actions are hard-
  denied and cannot be widened. The one pre-mortem check I will not sign off without is the
  **compound-Bash prefix-evasion test** (A.5) - that is where a too-clever allowlist could leak.
