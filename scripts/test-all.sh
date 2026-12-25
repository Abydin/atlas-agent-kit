#!/bin/sh
# Run every test suite in the repo. Exits non-zero if any suite fails.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export ATLAS_HOME="${ATLAS_HOME:-$ROOT}"
rc=0

echo "== python (hooks, memory, router, ledger)"
( cd "$ROOT" && python3 -m pytest -q scripts facade ) || rc=1

echo "== tools and installer"
( cd "$ROOT" && python3 -m pytest -q tools/fetch_media tools/gen_image scripts/test_wire_claude_settings.py ) || rc=1
( cd "$ROOT/tools/desktop" && python3 -m pytest -q tests ) || rc=1
bash "$ROOT/tests/install/test_install.sh" || rc=1

echo "== cockpit (vitest)"
( cd "$ROOT/cockpit" && pnpm test ) || rc=1

exit $rc
