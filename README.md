# atlas-agent-kit

A local-first toolkit for running a small team of role-based AI agents on your own machine, with a web console, a memory layer you approve by hand, a model router that prefers free models, and guardrail hooks that stop an agent from doing the things you never want done unattended (pushing code, publishing, spending money).

It is the engine extracted from a personal agent setup, cleaned of personal data and made configurable. It is a toolkit and a reference design, not a polished product. Read "Honest limitations" before you build on it.

Status: early, local use only. The agents are driven through the Claude Code CLI inside tmux sessions, so you need that installed to use the dispatch features. The console, memory scripts, router and hooks run without it.

## Quick start

```bash
git clone <your-copy-of-this-repo> atlas-agent-kit
cd atlas-agent-kit
./install.sh --dry-run      # prints every action, changes nothing
./install.sh                # checks prerequisites, asks before installing anything
```

The installer checks git, node (pnpm runs through `npx pnpm@10.34.9`), python3, yt-dlp, ffmpeg and, on macOS, cliclick. It shows the exact list of missing packages and asks y/N before running `brew install` (`--yes` answers for you; it never runs sudo and never pipes a download into a shell). It creates a local `.env` from `.env.example` (mode 0600, no keys), builds `.venv`, installs the cockpit dependencies, runs the fast test suites and prints the manual steps it cannot do: your API keys, the macOS Accessibility permission for desktop control, and any account sign-ins. It is safe to run twice. `./install.sh --wire-claude` also merges the guardrail hooks into `~/.claude/settings.json` after backing it up and showing a diff, and `./install.sh --uninstall` undoes that (if the repo is gone, copy `~/.claude/settings.json.atlas-agent-kit.bak` back over `~/.claude/settings.json`). Each hook is guarded so a moved or deleted repo allows instead of blocking. Optional Python extras (chromadb and friends, unpinned and unaudited) are opt-in: `./install.sh --with-extras`. Linux is supported where the tools allow: the script prints the apt command for you to run instead of running it.

## What is in the box

| Piece | Where | What it does |
|---|---|---|
| Cockpit | `cockpit/` | Next.js console: task board, agent roster and charters, approvals queue, reports, round table, model routing, config room, memory distill review. |
| Agent roles | `agents/` | A roster of generic role agents (builder, architect, researcher, debugger, writer, analyst, designer, maintainer, risk reviewer, memory keeper, and more) with charters, a handoff contract and escalation rules. |
| Guardrail hooks | `scripts/hooks/` | Claude Code `PreToolUse` and `PostToolUse` hooks: a push/PR gate, a configurable em-dash gate, a missing-command warning, an anti-surrender nudge, and tests. |
| Memory layer | `scripts/`, `facade/atlas_memory.py` | Propose, approve, apply: distill a session into candidate memories, queue them in the cockpit, write them only after a human approves. Optional semantic and hybrid recall. |
| Model router | `facade/` | Routes cheap tasks to free OpenRouter models first, falls back to local Ollama, with per-model cooldowns. Per-agent provider and model choice lives in `config/model-routing.json`. |
| MCP wiring | `mcp/` | Example MCP registration plus a small Google Sheets server as a fail-closed allowlist example. |
| Voice | `voice/` | Optional speech-to-text and text-to-speech servers and a wake-word listener. Needs model downloads. |
| Tools | `tools/` | Three standalone CLIs: media fetch (yt-dlp), image generation (OpenRouter) and desktop control (macOS accessibility tree). See `tools/README.md`. |

## Architecture in one picture

```
you
 |  approve / reject
 v
cockpit (Next.js, 127.0.0.1:8444)  <-- reads and writes -->  data/*.json, logs/*.jsonl
 |  dispatch                                                      ^
 v                                                                |
tmux sessions running Claude Code, one per agent  --- ledger_append.py (close the loop)
 |  tool calls
 v
guardrail hooks (git_push_gate, em_dash_gate, ...)  -->  allow / deny + reason

memory:  session --distill_session.py--> proposed ops --cockpit approval--> apply_distill.py --> memory folders
router:  task --facade/router.py--> free model (OpenRouter) --fallback--> local Ollama
```

More detail in `docs/ARCHITECTURE.md`. The safety design is in `docs/SAFETY-MODEL.md`.

## Quickstart

Requirements: Node 20 or newer, pnpm 9 or newer (or `npx pnpm@10`), Python 3.9 or newer. tmux and the Claude Code CLI are needed only for live agent dispatch.

```bash
git clone <your-copy-of-this-repo> atlas-agent-kit
cd atlas-agent-kit

# 1. Config (optional for a first look; needed for the router)
cp .env.example .env && chmod 600 .env      # install.sh does this for you
#    edit .env and set OPENROUTER_API_KEY if you want the free-model router; load it with: set -a; . ./.env; set +a

# 2. Cockpit
cd cockpit
pnpm install --frozen-lockfile
pnpm test            # unit tests
pnpm build           # production build
pnpm start           # serves http://127.0.0.1:8444 (set COCKPIT_PORT to change)
#    or, for development: pnpm dev   (http://127.0.0.1:8445)
```

Open http://127.0.0.1:8444. On a fresh clone the boards are empty by design: `data/*.json` ship as empty seeds. The agent roster is read from `agents/PANTHEON.md`.

Python side (hooks, memory, router) uses only the standard library for its tests:

```bash
python3 -m pip install pytest      # test runner only
ATLAS_HOME="$PWD" python3 -m pytest -q scripts facade
```

Optional extras for semantic memory recall: `pip install -r requirements.txt` (chromadb, rank_bm25). Without them, recall falls back to keyword search. `chromadb` is for local embedded use only: do not expose a Chroma server to a network. `requirements.txt` versions are not pinned, which is a known gap; pin and audit them before relying on them.

### Install the guardrail hooks

1. Open `config/claude-hooks.example.json`.
2. Replace `/path/to/atlas-agent-kit` with your checkout path.
3. Merge the `hooks` block into your Claude Code `settings.json`.

The push gate blocks `git push` and `gh pr create` until you create the go-ahead marker `~/.claude/atlas-goahead/git-push`. That is deliberate friction: a human says go, then the marker is created.

### Memory folders

Memory folders are configured, never hard-coded. By default there are two, under `memory/`. To use your own, copy `config/memory-roots.example.json`, edit it, and point `ATLAS_MEMORY_CONFIG` at it. The cockpit and Python scripts read the same file and validate the same folder shape. Keep a `home` folder and use absolute POSIX paths or current-user `~` / `~/...` paths for folders and project roots; every `project_roots` target must name a configured folder. Relative paths and named-user tilde paths are unsupported because their meaning can vary by process or machine. Malformed configuration (including invalid UTF-8, whitespace-only values, or invalid Unicode/NUL in paths or keys) falls back to the two built-in folders. Use the same supported path syntax for `ATLAS_MEMORY_CONFIG` and `ATLAS_HOME`; invalid config-file paths are ignored, and an invalid or unset `ATLAS_HOME` uses the checkout default (start the cockpit from its `cockpit/` directory). Existing roots are resolved against the filesystem rather than lexically collapsing paths through symlinks. Restart the cockpit after changing this file so it reloads the configuration.

### Optional provider-neutral role context

Use the read-only role discovery and retrieval helper without installing an agent runtime or configuring a model:

```bash
python3 scripts/role_context.py list
python3 scripts/role_context.py recall calliope "technical writing"
python3 -m unittest discover -s scripts -p test_role_context.py
```

The helper returns JSON excerpts from one selected role's `skills/*.md` only. Its default corpus follows `ATLAS_HOME` (or the checkout when unset); `--agents-dir` overrides it. A query with no lexical match returns `[]`; it does not load an entire playbook or make a model call. This is an opt-in local utility, **not** a new dispatch backend. The console's live dispatch still requires Claude Code and tmux. See [Role context and portable handoffs](docs/ROLE-CONTEXT.md) for limits, trust boundaries and a synthetic handoff example.

## Configuration reference

| Variable | Default | Used by |
|---|---|---|
| `ATLAS_HOME` | repo root | everything |
| `ATLAS_MEMORY_CONFIG` | unset (two default folders) | memory scripts and cockpit |
| `OPENROUTER_API_KEY` | unset | router, free-model helper |
| `COCKPIT_PORT`, `COCKPIT_DEV_PORT` | `8444`, `8445` | `pnpm start`, `pnpm dev` |
| `COCKPIT_EXTRA_ORIGINS` | unset | cockpit origin guard |
| `ATLAS_NTFY_TOPIC`, `ATLAS_NTFY_URL` | unset | push alerts |
| `COCKPIT_APPROVER_TOKEN` | unset (check off) | optional token for approvals PATCH (weaker than the file mode, see below) |
| `COCKPIT_APPROVER_TOKEN_FILE` | unset | path to a 0600 file holding the token (preferred) |
| `ATLAS_VOICE_HOST` | `127.0.0.1` | voice servers listen address |
| `ATLAS_EM_DASH_EXEMPT` | unset | em-dash gate private directories |
| `ATLAS_PYTHON` | venv if present, else `python3` | memory apply step |
| `CLAUDE_BIN`, `TMUX_BIN` | `claude`, `tmux` on PATH | agent dispatch |

Full list: `.env.example`.

## Safety model, briefly

- The cockpit binds to localhost, rejects cross-origin writes and requests whose Host header is not its own. It has no login. Anything that can reach `127.0.0.1:8444` (any local process or user on a shared machine) can dispatch agents, change the permission mode and restart the service, so do not run it on a shared host. Do not expose it to a network without putting authentication in front of it.
- Anything outward (publish, send, spend, write to another repo) goes through an approval intent you accept in the cockpit. The default permission deny list stops agents from approving their own intents, but the API does not authenticate who is approving: anything that can reach it can approve. Set `COCKPIT_APPROVER_TOKEN` to require an `x-approver-token` header on approvals (off by default). Use `COCKPIT_APPROVER_TOKEN_FILE` only: a path to a file with mode 0600 holding the token. An empty file, a group or world readable file, a symlink, a non-regular file, or a file not owned by the cockpit's user makes every approval fail (and logs one startup warning, never the token). File mode is supported on macOS and Linux; Windows is unsupported and fails closed. Do not use the `COCKPIT_APPROVER_TOKEN` env var for real protection: it works, but an environment variable is readable by any process of the same user (the kernel exposes a process's exec-time environment), so a same-user agent can recover it. The cockpit removes both variables from its own environment at startup and from every process it spawns, and the default agent permissions deny reading approver and token files, but none of this stops a hostile process running as the same OS user. Never put the token in `keys.env` or in a launchd plist, both of which agents or other processes can read. The approver token is a light control, not authentication: any process running as the same OS user can read the token file, the agent deny patterns are a speed bump and not a boundary, and anyone who needs a real boundary should run the cockpit under a separate OS account or in a sandbox. Use a long random token, at least 32 bytes (for example `openssl rand -hex 32`). The bundled browser UI does not send the header yet.
- Hooks are guards, not walls. They fail open on parse errors and exit 0 by design, so a bug in a hook never bricks your session. Do not treat them as a security boundary against a hostile model.
- The memory writer refuses any path outside the configured memory folders.

Details and the threat model are in `docs/SAFETY-MODEL.md`. Report vulnerabilities per `SECURITY.md`.

## Privacy notes

- Memory distillation and the free-model router can send session text and prompts to OpenRouter free models. Free-tier providers may log and retain prompts. Do not route sensitive material through them; use a local Ollama model or disable the free-model path if that matters to you.
- The voice servers (`voice/stt_server.py`, `voice/tts_server.py`) listen on `127.0.0.1` by default. They have no authentication. Setting `ATLAS_VOICE_HOST=0.0.0.0` exposes microphone transcription and speech synthesis to your whole network; only do that on a network you fully trust, behind a firewall or an authenticating proxy.

## Honest limitations

- What is not here: the original setup's supervisor, reconciler, job-hunt and personal automation, the browser cookie import, the persistent knowledge index and the memory library save mode. `tools/` covers only the three tools listed above. The desktop tool's Windows and Linux backends are included but lightly exercised.
- Built and exercised on macOS. The Python and Node code is portable in principle, but Linux and Windows are untested. Some scripts assume Homebrew style paths when you do not override them with environment variables.
- The optional role-context helper is not wired into automatic dispatch or a cross-device synchronization service. Live agent dispatch needs the Claude Code CLI and tmux. That CLI needs its own account. The kit adds no paid service, but it does not remove that dependency. Without it you still get the console, router, memory scripts and hooks.
- `pnpm lint` reports 0 errors and about 80 warnings inherited from the original code. `pnpm build` and `pnpm test` pass. Test files are excluded from the TypeScript build check (their typings are loose); vitest still runs them.
- Several cockpit panels have no data source in this extract and show empty or stale states: the machine health panel (its probe script was not included), the unblock and supervisor surfaces, and the morning brief.
- Design documents under `docs/` mention components that were left out of this extract (supervisor, reconciler). They are kept because code comments cite them.
- The cockpit reads optional personal files if they exist (`~/.claude/CLAUDE.md`, `~/.claude/atlas-session.md`) to fill the About page. If they are absent those panels are simply empty.
- Voice features need large model downloads (`voice/fetch_models.sh`) and a wake-word model you train yourself. They were not exercised as part of this extract.
- Per-agent model routing in `config/model-routing.json` names provider models by the aliases the author used. Edit it for the providers you actually have.
- No authentication on the cockpit, and no multi-user support.

## Repository layout

```
install.sh one-command setup (see Quick start)
tools/     media fetch, image generation, desktop control (tools/README.md)
cockpit/   Next.js console (app/, components/, lib/, config/agent-permissions.json)
agents/    role charters, pantheon roster, handoff and spine docs, relationships
scripts/   memory layer, hooks/, ledger, learning loop
facade/    model router, free-model pool, cooldowns, memory recall facade
config/    routing, runtime switches, policies, examples
data/      empty seed state for the cockpit
mcp/       example MCP wiring and a fail-closed allowlist Sheets example
voice/     optional STT, TTS and wake-word
docs/      architecture, safety model, design notes, porting notes
```

## Contributing and security

See `CONTRIBUTING.md` before opening a pull request and `SECURITY.md` for how to report a vulnerability.

## License

MIT. See `LICENSE`.
