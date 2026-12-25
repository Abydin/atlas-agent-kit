#!/bin/bash
# Atlas session command - run by ttyd on EVERY web-terminal connection (t-267).
#
# Split out of atlas_terminal.sh so the permission mode is read at CONNECT time,
# not at ttyd service start: atlas_terminal.sh execs ttyd once, and anything
# evaluated there would freeze the mode until the launchd service restarts.
#
# Reads atlas_permission_mode from config/runtime.json - the SAME key the cockpit
# bridge (cockpit/lib/permissionMode.ts, used by ensureSession) reads - so both
# spawn paths of the one shared `atlas` tmux session stay in lockstep. With
# `new-session -A` the flag only matters when this connection is the one that
# cold-creates the session; attaching to a live session ignores the command.
#
# SECURITY: allowlist mirrors ATLAS_PERMISSION_MODES in permissionMode.ts.
# Anything unreadable/unknown resolves to the safe "default" - bypassPermissions
# only ever happens when runtime.json explicitly says so.
#
# t-283: deliberately NO --continue here. This command only actually spawns
# `claude` when the `atlas` session is dead (new-session -A ATTACHES to a live
# session instead - see the comment above), which is exactly the "first cold
# spawn" case that bridge.ts's buildAtlasSpawnArgs/ensureSession also refuses to
# pass --continue for: interactive `claude --continue` with no prior
# conversation in the cwd prints "No conversation found to continue" and exits
# immediately (verified manually). The mode-change respawn path
# (restartAtlasSession in bridge.ts) always kills the session first and passes
# --continue on its OWN respawn; by the time ttyd's `-A` runs again here it just
# attaches to that already-resumed session, so this script never needs to carry
# --continue itself. If that invariant ever changes (e.g. this script starts
# being the one that survives a mode change), revisit in lockstep with
# buildAtlasSpawnArgs.
set -u

ATLAS_HOME="${ATLAS_HOME:-$(cd "$(dirname "$0")/.." && pwd)}"
RUNTIME_JSON="${ATLAS_HOME}/config/runtime.json"
MODE="$(/usr/bin/python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("atlas_permission_mode","default"))' "$RUNTIME_JSON" 2>/dev/null || echo default)"
case "$MODE" in
  default|acceptEdits|plan|bypassPermissions|auto|manual) ;;
  *) MODE=default ;;
esac

exec "${TMUX_BIN:-tmux}" new-session -A -s atlas -c "$HOME" claude --permission-mode "$MODE"
