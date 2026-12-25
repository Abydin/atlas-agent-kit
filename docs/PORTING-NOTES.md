# Porting notes

This repository is a cleaned extract of the engine of a private agent setup. These notes record what was kept, what was left out, and how personal specifics were turned into configuration. The extract was made by copying selected files only. No version history was carried over.

## Inventory and decisions

Source tree: 850 tracked files across 19 top level groups. This repository: 431 files at the time of the initial commit.

| Source group | Source files | Decision | Notes |
|---|---|---|---|
| console app (Next.js) | 314 | Included, 303 files | Machine-specific values became configuration or generic placeholders. |
| agent role definitions | 106 | Included, role charters only (36 files) | Charters were kept and made generic; accumulated runtime files were not copied. |
| scripts | 130 | Included, 28 files | Kept: memory layer (distill, apply, index, recall, learn), ledger writer, guardrail hooks and their tests, cockpit start script. Everything else was left out as out of scope or environment-specific. |
| documentation | 62 | Included, 8 files (plus new docs) | Kept design notes that code comments cite. Other documents were left out as out of scope. |
| experiments | 47 | Excluded | Out of scope. |
| browser automation | 43 | Excluded | Out of scope. |
| configuration | 39 | Included, 9 files | Routing, model registry, runtime switches, cooldowns, free-model pool and unblock policy kept as generic defaults. Other configuration was left out as environment-specific. Runtime switches were reset to conservative defaults. |
| desktop workflow runner | 28 | Excluded | Out of scope. |
| data | 17 | Replaced by empty seeds (10 files) | Runtime state was not copied. Only the shape of each file was kept. A public model price catalog was kept. |
| voice | 14 | Included, 9 files | Servers, wake-word scripts and the character data. Service definitions with absolute paths were dropped. |
| MCP | 12 | Included, 13 files | A fail-closed allowlist Sheets example (test fixtures neutralized) plus new example wiring. |
| notes vault | 11 | Excluded | Out of scope. |
| agent terminal | 8 | Included, 1 file | The session launcher, needed by a cockpit lockstep test. Logs, session state and spend records dropped. |
| facade (router, memory recall) | 6 | Included, 6 files | Paths and memory folder maps became configuration. |
| root files | 5 | Replaced | Project map and readme rewritten. |
| bin | 3 | Included, 1 file | The dispatch helper. |
| archive, tools, local agent defs | 5 | Excluded | Out of scope. |

## What was changed rather than copied

- Absolute and home-relative paths were replaced by `ATLAS_HOME` (default: the repository root, derived from the file location) or by environment variables.
- The set of memory folders and the cwd-to-folder routing table, which were hard-coded literals in four files, now come from one config file (`ATLAS_MEMORY_CONFIG`, shape in `config/memory-roots.example.json`) read by both Python and TypeScript.
- Hostnames, private network addresses and machine labels became `COCKPIT_EXTRA_ORIGINS`, `NEXT_PUBLIC_TTYD_URL` or neutral labels such as `local` and `remote`.
- Real project, employer, client and collaborator names in code, tests, fixtures and comments became neutral placeholders (`example-app`, `client-a`, `client-b`).
- The owner of the original setup is referred to as "the user". The handle used for the owner in a few UI and data fields is `owner`.
- Chat-app specific tool names in permission lists became generic names.
- The em-dash gate no longer hard-codes private directories; they come from `ATLAS_EM_DASH_EXEMPT`.
- Permission patterns may use `$ATLAS_HOME`; the cockpit expands it when it generates per-agent settings.
- Dash characters (U+2014, U+2013) were replaced with hyphens in all prose, comments and strings. The one place that must detect an em dash writes it as an escape sequence.
- Runtime switches in `config/runtime.json` were reset: capped build, pause and resume, unblock automation and permission bypass are all off.
- Optional state files that tests wrote during extraction were removed.

## Verification performed

In short: both Python and TypeScript suites pass, the production build succeeds, and a fresh clone was installed and started following only the README.

## Known gaps left on purpose

- Several cockpit panels read data produced by components that were not extracted (machine probe, supervisor, reconciler, morning brief). They render empty states.
- Design documents mention those components. They are kept because code comments point at them.
- Lint warnings inherited from the original code were left as they are.
