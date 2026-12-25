# Contributing

Thanks for looking. This project is small and opinionated, so a short note before you start.

## Ground rules

- Keep it local-first and zero-cost by default. A feature that needs a paid service must be optional and off by default.
- No personal data in the repo: no real names, emails, hostnames, paths, tokens or account ids. Use placeholders such as `example-app` and `client-a`.
- No hard-coded absolute paths. Resolve from `ATLAS_HOME` or a config file, and give it a sensible default.
- Do not add dashes (U+2014 or U+2013) to prose, comments or UI strings. Use a hyphen, a comma or a middot.
- Guardrails fail open on parse errors and always exit 0. Keep that contract for any new hook.

## Development loop

```bash
# cockpit
cd cockpit
pnpm install --frozen-lockfile
pnpm test
pnpm lint
pnpm build

# python
cd ..
ATLAS_HOME="$PWD" python3 -m pytest -q scripts facade
```

`scripts/test-all.sh` runs both. The tools and the installer have their own tests: `python3 -m pytest -q tools/fetch_media tools/gen_image`, `(cd tools/desktop && python3 -m pytest -q tests)` and `bash tests/install/test_install.sh`.

## Pull requests

Issues are disabled. Contributions are pull requests only, small and focused: one logical change per PR, with tests (a bug fix starts with a failing test).

- Before opening a PR, run `pnpm test`, `pnpm lint` (0 errors) and the Python suites above, and say in the description what you ran.
- Update `docs/` when you change behavior that a doc describes.
- No personal data in commits (names, emails, hostnames, paths, tokens).
- Security problems: do not open a PR or issue. See `SECURITY.md`.
- This is an early reference toolkit with no support promise. PRs may be slow to get a reply or may be declined.
- By contributing you agree your work is licensed under the MIT licence in `LICENSE`.

## Adding an agent role

1. Copy an existing `agents/<name>/AGENT.md` and change the front matter and charter.
2. Add a row to the roster table in `agents/PANTHEON.md` (the cockpit parses that table).
3. Optionally add an entry to `voice/voices.json` and `config/model-routing.json`.
4. Keep the "Closing the loop" contract section so the agent reports through `scripts/ledger_append.py`.

## Adding a guardrail hook

Hooks read the tool call as JSON on stdin and print a `hookSpecificOutput` JSON object. Put the decision in the JSON, exit 0, and add a test next to the hook. See `scripts/hooks/git_push_gate.py` and `scripts/hooks/test_em_dash_gate.py` for the pattern.
