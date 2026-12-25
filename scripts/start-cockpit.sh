#!/bin/sh
# start-cockpit.sh - start the cockpit in production mode.
#
# Sources config/keys.env if it exists (never committed; copy from
# .env.example), exports a per-boot identity nonce that /api/health reports,
# then runs `pnpm start` from the cockpit directory.
#
#   sh scripts/start-cockpit.sh
#
# Env: ATLAS_HOME (default: repo root), COCKPIT_PORT (default 8444),
#      PNPM (default: pnpm; e.g. PNPM="npx --yes pnpm@10" if your shim is broken).
#
# Env: ATLAS_HOME (default: the repo root this script lives in),

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ATLAS_HOME="${ATLAS_HOME:-$(cd "${SCRIPT_DIR}/.." && pwd)}"
export ATLAS_HOME

SECRETS_FILE="${ATLAS_HOME}/config/keys.env"
if [ -f "${SECRETS_FILE}" ]; then
  # shellcheck source=/dev/null
  . "${SECRETS_FILE}"
fi

# Identity nonce. A fresh per-boot id is exported into the server's env
# (surfaced by /api/health) and also written to a file a watchdog can read as
# the "expected" nonce, so a stale instance answering the port cannot pass as
# this one.
COCKPIT_BOOT_ID="$(uuidgen 2>/dev/null || date +%s)"
export COCKPIT_BOOT_ID
mkdir -p "${ATLAS_HOME}/logs"
printf '%s' "${COCKPIT_BOOT_ID}" > "${ATLAS_HOME}/logs/cockpit_boot_id"

cd "${ATLAS_HOME}/cockpit" || exit 1
# shellcheck disable=SC2086
exec ${PNPM:-pnpm} start
