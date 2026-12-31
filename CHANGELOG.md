# Changelog

## Unreleased

- Add a dependency-free, opt-in role context CLI to list role names and return bounded lexical excerpts from one selected role's local skill files.
- Add deterministic synthetic tests for role isolation, path handling, truncation, no-match and JSON CLI output.
- Document portable task handoff guidance, safety boundaries and existing runtime limitations.
- Honor the configured `ATLAS_HOME` for role context, score whole source tokens rather than clipped fragments, and keep ordinary fenced code examples intact at section boundaries.
- Validate memory-folder configuration consistently in Python and the cockpit, including malformed JSON and missing folder targets. Update the routing regression tests to use actual shared config and synthetic project roots.
- Match Python and cockpit memory-config validation for Unicode whitespace, strict UTF-8, NUL and unpaired surrogate values.
- Restrict shared memory paths to absolute POSIX or current-user tilde paths; preserve symlink-aware filesystem resolution and refuse unreachable roots.
- Use the same configured-home expansion and fallback for role context discovery, including literal current-user tilde paths.

The existing Claude Code/tmux dispatch, approval gates, memory writers and cockpit runtime are unchanged. This release candidate adds no new provider integration or hosted service.
