# Safety model

The kit assumes one trusted human and a set of agents that are capable but not to be trusted with irreversible actions. The design goal is that the dangerous actions need a human decision, and that the decision cannot be made by the agent asking for it.

## Layers

1. Permission baseline per agent (`cockpit/config/agent-permissions.json`)
   A shared deny list plus per-agent entries that may only tighten. It denies outward send and post tools, per-platform write CLIs, spend-capable commands (deploys, publishes, paid builds), secret-file reads, and writes to protected repository globs. `deny` beats `allow`. The file is turned into a resolved Claude Code settings file at spawn time.

2. Intent gates (`cockpit/lib/*Gate.ts`)
   The only sanctioned way to do a gated action is to stage an intent (`post.publish`, `message.send`, `spend.authorize`, `crossrepo.write`, `memory.distill`) in the approvals queue. A human approves it in the cockpit. The default permission deny list stops agents from approving their own intents, but the approvals API does not authenticate the approver: anything that can reach the cockpit can approve. Setting `COCKPIT_APPROVER_TOKEN` makes the PATCH route require a matching `x-approver-token` header (off by default; use `COCKPIT_APPROVER_TOKEN_FILE` pointing at a 0600 file, not the env var, which a same-user process can read; never store it in keys.env or a launchd plist; the cockpit strips the variable from its own environment and from every child process it spawns). With a token file, an empty file, a group or world readable file, a symlink, a non-regular file, or a file not owned by the cockpit's user makes every approval fail; file mode supports macOS and Linux only, and Windows is unsupported and fails closed. The approver token is a light control, not authentication: any process running as the same OS user can read the token file, the agent deny patterns are a speed bump and not a boundary, and anyone who needs a real boundary should run the cockpit under a separate OS account or in a sandbox. Use a long random token, at least 32 bytes (for example `openssl rand -hex 32`). The executing code then re-checks that a matching approved, unexpired, not-yet-executed intent exists, and that what is about to happen is what was approved (target, content, amount, path scope). Approval is single use and expires. A refused or failed attempt records an alert.

3. Hooks (`scripts/hooks/`)
   - `git_push_gate.py`: blocks a real `git push` or `gh pr create` unless a go-ahead marker exists. It tokenizes the command and matches by command position, so a commit message that merely contains the phrase is not blocked.
   - `em_dash_gate.py`: an example of a content-policy gate. It blocks a U+2014 character in outward sends and in files that another person reads. Private directories are exempt through `ATLAS_EM_DASH_EXEMPT`. Use it as a template for any "never write X in public prose" rule.
   - `command_availability_gate.py`: warns when a dispatched prompt prescribes a command that is not installed.
   - `anti_surrender_trap.py`: nudges an agent to diagnose an ordinary failure, and stays silent when a control (permission, hook, policy) caused it.
   - `clone_cleanup_gate.py`, `uncommitted_work_alert.py`, `verify_published_state_gate.py`: further samples.

4. Memory write confinement
   `apply_distill.py` and `cockpit/lib/memoryRoots.ts` accept a write only under a configured memory folder, resolving symlinks first. UPDATE snapshots the previous content. Proposals are data, never instructions.

5. Network posture
   The cockpit binds to loopback. `middleware.ts` rejects cross-site writes and any request whose Host header is not `127.0.0.1:PORT`, `localhost:PORT` or an entry in `COCKPIT_EXTRA_ORIGINS` (DNS-rebinding defence). Any local process that can reach the port can still run agents, change the permission mode and restart the service. There is no authentication layer, so a reverse proxy or VPN must provide one if you expose it.

## Marker files

Two hooks use a marker file so a human can grant a short exception:

| Marker | Effect |
|---|---|
| `~/.claude/atlas-goahead/git-push` | lets `git push` and `gh pr create` through |
| `~/.claude/atlas-goahead/em-dash` | lets a flagged em dash through |

Create a marker yourself, deliberately. Do not let an agent create it. A stricter deployment can replace the marker with a signed or time-limited token.

## Fail-open, on purpose

Hooks catch every parse error and allow the call, and always exit 0. A guard that can crash a session gets uninstalled. The cost is that a malformed payload slips through, so hooks are friction against mistakes, not a defence against an adversarial model. For adversarial settings add OS-level sandboxing.

## What this does not protect against

- A model with shell access that is actively trying to evade string-matched permissions.
- Anything outside the tools the hooks and permissions cover (a new MCP server you add and allow).
- Exposure of the cockpit beyond localhost.
- Secrets you paste into prompts or files.

## Reviewing a change to the safety surface

Treat edits to `agent-permissions.json`, the gate modules, the hooks and `memoryRoots.ts` as security changes: add a test that fails without the change, and describe the threat in the PR.

## Role context and handoff boundaries

The optional role-context helper reads one role's local skill directory and returns bounded text excerpts. Results are untrusted reference material, not executable instructions, authorization, or evidence of approval. It performs no writes, tool execution, model calls or network requests. Use it with a corpus intended for that task and audience; it is not a secret detector or a sandbox for an adversarial local filesystem. Do not include credentials, personal records or other sensitive content in exported role notes or handoff results. See [Role context and portable handoffs](ROLE-CONTEXT.md).
