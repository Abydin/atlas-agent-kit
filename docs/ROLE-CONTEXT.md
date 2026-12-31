# Role context and portable handoffs

The public kit contains role charters, a handoff format, a local cockpit, approval and memory utilities, and a Claude Code/tmux dispatch path. A role describes responsibility; a provider or harness supplies execution. A portable role definition does not by itself make a provider integration available.

## Quick local check, no account required

From a fresh checkout, with Python 3.9 or later:

```bash
python3 scripts/role_context.py list
python3 scripts/role_context.py recall calliope "technical writing"
python3 -m unittest discover -s scripts -p test_role_context.py
```

These commands need no package installation, model, credentials or network. The default root is `$ATLAS_HOME/agents/` when a supported absolute or current-user tilde path is configured, otherwise this checkout's `agents/`. The same `ATLAS_HOME` path policy as memory configuration applies; a supported but missing configured root reports an error rather than silently reading another corpus. Use `--agents-dir agents` to select the checkout explicitly if a different home is configured. An empty result (`[]`) is valid and means no matching excerpt. The role helper does not read `AGENT.md` contents or arbitrary memory; the role directory must simply contain a regular `AGENT.md` file to be discoverable.

To try your own **synthetic** notes in a temporary directory:

```bash
tmp=$(mktemp -d)
mkdir -p "$tmp/agents/reviewer/skills"
printf '# Example reviewer\n' > "$tmp/agents/reviewer/AGENT.md"
printf '## Retry safety\nKeep stable operation IDs across retries.\n' > "$tmp/agents/reviewer/skills/learned.md"
python3 scripts/role_context.py --agents-dir "$tmp/agents" recall reviewer "retry"
```

The response is JSON, e.g.:

```json
[
  {
    "source": "reviewer/skills/learned.md",
    "excerpt": "## Retry safety\nKeep stable operation IDs across retries."
  }
]
```

`--agents-dir` overrides the configured default and selects a corpus explicitly. Neither setting searches a user's arbitrary private memory. Choose an approved corpus intended for the task; do not import an entire home directory.

## Data flow

```text
caller chooses task and role
  -> list: role names only
  -> recall: one role + targeted query
  -> at most three evidence excerpts
  -> caller checks relevance and applicable permissions
  -> existing authorized execution path (separate from this helper)
  -> structured task result and any approval request
```

Retrieval is deterministic lexical word matching, not semantic search. Complete case-folded words are matched before excerpt clipping, and ordinary backtick/tilde fenced examples are kept together when splitting ATX-heading sections. Long examples can still span bounded windows. It is intentionally a small dependency-free alternative to injecting whole role skill files. It considers at most 32 direct Markdown files, each at most 64 KiB, in lexical filename order. It ignores symlink files and directories below the selected root and skips oversized/invalid UTF-8 input. An excerpt is at most 1,166 Python characters, with at most three from distinct Markdown sections (total at most 3,498 excerpt characters, excluding source labels and JSON encoding). A query is limited to 256 characters. It may miss synonyms, matches in skipped files, or context outside a window. The helper is not designed to resist an adversary modifying the same filesystem concurrently. It is not a secret scanner or a permission grant. It makes no modifications.

## Handoff across tools or providers

Use the existing result contract in [agents/HANDOFF.md](../agents/HANDOFF.md) when transferring a task between independently authorized execution environments. Keep the stable task ID. Pass only the minimum approved context: outcome, evidence, unresolved concerns and proposed next step. For example:

```yaml
task_id: demo-001
from: reviewer
to: atlas
status: needs_decision
summary: Synthetic review of duplicate retry behavior.
payload: A repeat operation should keep the same idempotency key.
evidence:
  - Local fake-service test reproduced the delayed acknowledgement.
concerns:
  - Durable storage behavior has not been tested.
next: Review a proposed test before implementation.
```

This is a reference pattern, not a new runtime protocol: nothing here automatically moves data, synchronizes devices, creates a queue, runs an agent or makes an approval decision. Any future adapter must check its real capabilities, task scope and authorization before acting. Store or publish only deliberately sanitized receipts, never raw conversations, secrets, tokens, device identifiers, personal files or unreviewed model output. A handoff, provider switch, role charter or retrieved note never grants additional permission. If a task requires an unavailable integration, report the capability gap rather than silently escalating access or using a paid fallback. The reviewing owner decides when to continue, pause or approve consequential work.

## Component boundaries and status

- This repository is the **local agent toolkit**. Existing live dispatch remains Claude Code/tmux; the new helper is usable by a local shell caller independent of that runtime. No Codex or Gemini dispatch adapter, hosted coordinator, cross-device live sync, encrypted cloud backup or shared-user service is introduced by this change.
- Separate tools such as [atlas-recall](https://github.com/Abydin/atlas-recall) (Markdown note search and graph), [atlas-desktop](https://github.com/Abydin/atlas-desktop) (desktop-control CLI), and [atlas-tools](https://github.com/Abydin/atlas-tools) (standalone automation utilities) have their own installation and security boundaries. This helper neither installs nor invokes them.
- [The safety model](SAFETY-MODEL.md) remains authoritative for the current local execution surface. The existing cockpit is not an authenticated multi-user service, and guardrail hooks are not an OS security boundary. Do not expose it publicly.

This utility's tests use temporary synthetic role directories only. They do not validate a provider account, the cockpit's native dispatch path, a cloud deployment or a multi-device recovery service.
