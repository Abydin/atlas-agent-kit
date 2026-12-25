#!/usr/bin/env bash
# atlas-agent-kit installer. macOS first, Linux where the tools allow.
#
#   ./install.sh [--yes] [--dry-run] [--skip-tests] [--skip-extras]
#                [--wire-claude] [--claude-only] [--uninstall]
#
# What it does: checks prerequisites, offers to install the missing ones with
# Homebrew (macOS) after showing the exact list, creates a local .env from
# .env.example (mode 0600, no keys), builds a Python venv, installs the cockpit
# dependencies, runs the fast test suites, and prints the manual steps it cannot
# do. Safe to run twice. It never runs sudo, never pipes a download into a
# shell, and never reads, prompts for or prints an API key.
#
#   --yes          answer y to every question (non-interactive)
#   --dry-run      print every action, change nothing
#   --skip-tests   skip the smoke tests
#   --with-extras  also install the optional Python extras (requirements.txt:
#                  chromadb and friends; unpinned and unaudited, so opt-in)
#   --wire-claude  also merge the guardrail hooks into ~/.claude/settings.json
#                  (backup first, diff shown, asks before writing)
#   --claude-only  with --wire-claude: do only that step
#   --uninstall    undo --wire-claude using its backup. Removes nothing else.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
YES=0
DRY=0
SKIP_TESTS=0
WITH_EXTRAS=0
WIRE=0
CLAUDE_ONLY=0
UNINSTALL=0
YTDLP_PIN="2026.07.04"   # used only for the Linux venv install of yt-dlp; yt-dlp breaks often, bump it when a site stops working
PNPM="pnpm@10.34.9"      # exact pnpm, run through npx

usage() { sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }

for arg in "$@"; do
  case "$arg" in
    --yes|-y) YES=1 ;;
    --dry-run) DRY=1 ;;
    --skip-tests) SKIP_TESTS=1 ;;
    --with-extras) WITH_EXTRAS=1 ;;
    --wire-claude) WIRE=1 ;;
    --claude-only) CLAUDE_ONLY=1; WIRE=1 ;;
    --uninstall) UNINSTALL=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $arg" >&2; usage >&2; exit 2 ;;
  esac
done

say() { printf '%s\n' "$*"; }
step() { printf '\n== %s\n' "$*"; }
# act "description" cmd args...: print, and run unless --dry-run
act() {
  local desc="$1"; shift
  if [ "$DRY" -eq 1 ]; then
    printf '[dry-run] %s\n          %s\n' "$desc" "$*"
    return 0
  fi
  printf '%s\n' "$desc"
  "$@"
}
confirm() {
  # confirm "question": 0 = yes. --yes answers y. A non-interactive shell without --yes answers n.
  local q="$1" reply
  if [ "$YES" -eq 1 ]; then say "$q [y/N] y (--yes)"; return 0; fi
  if [ "$DRY" -eq 1 ]; then say "[dry-run] would ask: $q [y/N]"; return 1; fi
  if [ ! -t 0 ]; then say "$q [y/N] n (not interactive; pass --yes to accept)"; return 1; fi
  printf '%s [y/N] ' "$q"
  read -r reply || return 1
  case "$reply" in y|Y|yes|YES) return 0 ;; *) return 1 ;; esac
}
have() { command -v "$1" >/dev/null 2>&1; }

OS="$(uname -s)"
case "$OS" in
  Darwin) PLATFORM=macos ;;
  Linux) PLATFORM=linux ;;
  *) echo "unsupported OS: $OS (macOS and Linux only; Windows is not supported)" >&2; exit 2 ;;
esac

SETTINGS="${HOME}/.claude/settings.json"
WIRE_PY="$ROOT/scripts/wire_claude_settings.py"

# ---------------------------------------------------------------- claude wiring
wire_claude() {
  step "Claude Code hooks"
  if ! have python3; then say "python3 is required for this step"; return 1; fi
  say "Settings file: $SETTINGS"
  say "Hooks come from config/claude-hooks.example.json (push gate, em-dash gate, command check, anti-surrender nudge)."
  say "Each hook is guarded: if this repo is moved or deleted it silently allows instead of blocking."
  say "Manual revert: copy $SETTINGS.atlas-agent-kit.bak over $SETTINGS (then delete the .json manifest next to it)."
  say "MCP servers are NOT written: they need your own credentials and allowlists."
  say "See mcp/mcp.example.json and run 'claude mcp add ...' for the ones you want."
  local out
  out="$(python3 "$WIRE_PY" wire --settings "$SETTINGS" --repo "$ROOT")" || return 1
  printf '%s\n' "$out"
  case "$out" in *"already wired"*) return 0 ;; esac
  if [ "$DRY" -eq 1 ]; then say "[dry-run] would ask before writing, then back up and merge"; return 0; fi
  if confirm "Write these changes to $SETTINGS (a backup is made first)?"; then
    python3 "$WIRE_PY" wire --settings "$SETTINGS" --repo "$ROOT" --apply
  else
    say "Skipped. Nothing was written."
  fi
}

uninstall_claude() {
  step "Undo Claude Code wiring"
  have python3 || { say "python3 is required"; return 1; }
  local out
  out="$(python3 "$WIRE_PY" unwire --settings "$SETTINGS")" || return 1
  printf '%s\n' "$out"
  case "$out" in *"nothing to"*) return 0 ;; esac
  if [ "$DRY" -eq 1 ]; then say "[dry-run] would ask before writing"; return 0; fi
  if confirm "Apply this to $SETTINGS?"; then
    python3 "$WIRE_PY" unwire --settings "$SETTINGS" --apply
  else
    say "Skipped. Nothing was written."
  fi
  say "Left in place: .env, .venv, cockpit/node_modules. Delete them by hand if you want them gone."
  say "If this repo is ever moved or deleted: copy $SETTINGS.atlas-agent-kit.bak over $SETTINGS, then delete $SETTINGS.atlas-agent-kit.json."
}

if [ "$UNINSTALL" -eq 1 ]; then uninstall_claude; exit $?; fi
if [ "$CLAUDE_ONLY" -eq 1 ]; then wire_claude; exit $?; fi

# ---------------------------------------------------------------- prerequisites
step "Checking prerequisites ($PLATFORM)"
MISSING=()      # tool names
BREW_PKGS=()    # matching brew formulae
need() { # need <command> <brew formula> <why>
  if have "$1"; then
    printf '  ok       %-9s %s\n' "$1" "$(command -v "$1")"
  else
    printf '  MISSING  %-9s %s\n' "$1" "$3"
    MISSING+=("$1"); BREW_PKGS+=("$2")
  fi
}
need git git "version control"
need node node "cockpit and pnpm (Node 20 or newer)"
need python3 python "memory scripts, hooks, tests"
need ffmpeg ffmpeg "audio and video handling for media tools"
if [ "$PLATFORM" = macos ]; then
  need yt-dlp yt-dlp "tools/fetch_media"
  need cliclick cliclick "tools/desktop (mouse and keyboard)"
else
  if have yt-dlp; then printf '  ok       %-9s %s\n' yt-dlp "$(command -v yt-dlp)"; else
    printf '  MISSING  %-9s %s\n' yt-dlp "tools/fetch_media (will be installed into .venv, pinned)"; fi
fi
have npx && printf '  ok       %-9s uses: npx --yes pnpm@10.34.9\n' pnpm || printf '  MISSING  %-9s comes with node (npx)\n' pnpm
have tmux && printf '  ok       %-9s\n' tmux || printf '  optional %-9s only for live agent dispatch\n' tmux

if have node; then
  node_major="$(node -p 'process.versions.node.split(".")[0]')"
  if [ "$node_major" -lt 20 ]; then
    say "  WARNING  node $node_major is older than 20; the cockpit needs 20 or newer"
  fi
fi

if [ "${#MISSING[@]}" -gt 0 ]; then
  step "Missing packages"
  if [ "$PLATFORM" = macos ]; then
    if have brew; then
      say "Homebrew would run exactly:"
      say "  brew install ${BREW_PKGS[*]}"
      if [ "$DRY" -eq 1 ]; then
        say "[dry-run] would ask: Install these with Homebrew? [y/N]"
        say "[dry-run] would run: brew install ${BREW_PKGS[*]}"
      elif confirm "Install these with Homebrew?"; then
        act "Installing with Homebrew" brew install "${BREW_PKGS[@]}"
      else
        say "Not installing. Re-run when ready, or install them yourself."
      fi
    else
      say "Homebrew is not installed. Install it from https://brew.sh (the page shows the official command; this script will not run it for you), then re-run."
    fi
  else
    say "On Debian or Ubuntu, run this yourself (this script never uses sudo):"
    say "  sudo apt-get install -y git nodejs python3 python3-venv ffmpeg"
    say "Other distributions: install the same tools with your package manager."
  fi
fi

# ---------------------------------------------------------------- .env
step "Local settings (.env)"
if [ -e "$ROOT/.env" ]; then
  say ".env already exists: leaving its contents alone."
  if [ "$DRY" -eq 1 ]; then say "[dry-run] would ensure mode 0600"; else chmod 600 "$ROOT/.env"; fi
else
  act "Creating .env from .env.example (empty values, mode 0600)" \
    bash -c 'umask 077; cp "$1" "$2"; chmod 600 "$2"' _ "$ROOT/.env.example" "$ROOT/.env"
fi
say "Add keys by editing .env yourself. This script never asks for, reads or prints them."

# ---------------------------------------------------------------- python venv
step "Python environment (.venv)"
PY=python3
if have python3; then
  if [ -d "$ROOT/.venv" ]; then
    say ".venv already exists."
  else
    act "Creating .venv" python3 -m venv "$ROOT/.venv" || say "venv creation failed (on Debian: apt-get install python3-venv)"
  fi
  if [ -x "$ROOT/.venv/bin/python" ]; then PY="$ROOT/.venv/bin/python"; fi
  if [ "$WITH_EXTRAS" -eq 1 ]; then
    say "Optional extras from requirements.txt are unpinned and unaudited (see the file); chromadb is a large download."
    act "Installing requirements.txt into .venv" "$ROOT/.venv/bin/python" -m pip install --quiet -r "$ROOT/requirements.txt" \
      || say "  extras failed to install; the core scripts and tests do not need them"
  else
    say "Skipping the optional Python extras (unpinned, unaudited). Add them with: ./install.sh --with-extras"
  fi
  if [ "$PLATFORM" = linux ] && ! have yt-dlp; then
    act "Installing yt-dlp==$YTDLP_PIN into .venv" "$ROOT/.venv/bin/python" -m pip install --quiet "yt-dlp==$YTDLP_PIN" \
      || say "  yt-dlp install failed"
  fi
  act "Installing pytest into .venv for the smoke tests" "$ROOT/.venv/bin/python" -m pip install --quiet pytest \
    || say "  pytest install failed"
else
  say "python3 not found: skipping the Python environment."
fi

# ---------------------------------------------------------------- cockpit deps
step "Cockpit dependencies"
if have npx; then
  act "Installing cockpit packages (frozen lockfile)" \
    bash -c 'cd "$1/cockpit" && npx --yes "$2" install --frozen-lockfile' _ "$ROOT" "$PNPM" \
    || say "  cockpit install failed"
else
  say "node/npx not found: skipping the cockpit."
fi

# ---------------------------------------------------------------- smoke tests
RESULTS=()
if [ "$SKIP_TESTS" -eq 1 ]; then
  step "Smoke tests"; say "Skipped (--skip-tests)."
elif [ "$DRY" -eq 1 ]; then
  step "Smoke tests"; say "[dry-run] would run: python tests (scripts, facade, tools) and the cockpit vitest suite"
else
  step "Smoke tests"
  if [ -x "$ROOT/.venv/bin/python" ] && "$ROOT/.venv/bin/python" -c 'import pytest' 2>/dev/null; then
    if ( cd "$ROOT" && ATLAS_HOME="$ROOT" "$ROOT/.venv/bin/python" -m pytest -q scripts facade tools/fetch_media tools/gen_image ); then
      RESULTS+=("python suites: PASS")
    else RESULTS+=("python suites: FAIL"); fi
  else RESULTS+=("python suites: not run (no venv with pytest)"); fi
  if have npx && [ -d "$ROOT/cockpit/node_modules" ]; then
    if ( cd "$ROOT/cockpit" && npx --yes "$PNPM" test ); then RESULTS+=("cockpit tests: PASS")
    else RESULTS+=("cockpit tests: FAIL"); fi
  else RESULTS+=("cockpit tests: not run (dependencies not installed)"); fi
fi

# ---------------------------------------------------------------- optional wiring
if [ "$WIRE" -eq 1 ]; then wire_claude || true; fi

# ---------------------------------------------------------------- summary
step "Summary"
if [ "${#RESULTS[@]}" -gt 0 ]; then printf '  %s\n' "${RESULTS[@]}"; fi
cat <<'MSG'

Next, by hand (this script cannot do these):
  1. Add your keys to .env (for example OPENROUTER_API_KEY). Then load them in a shell with:
       set -a; . ./.env; set +a
  2. Desktop control (tools/desktop) on macOS: System Settings > Privacy & Security > Accessibility,
     switch on the terminal app you run it from. For web pages also enable the browser's
     "Allow JavaScript from Apple Events". The tool drives your real, logged-in browser.
  3. Sign-ins (Gmail, Google Sheets, GitHub and so on) are per user and not shipped. Do them yourself.
  4. Start the cockpit:  cd cockpit && npx --yes pnpm@10.34.9 build && npx --yes pnpm@10.34.9 start
     then open http://127.0.0.1:8444
  5. Optional: ./install.sh --wire-claude --claude-only   adds the guardrail hooks to Claude Code.
MSG
for r in "${RESULTS[@]+"${RESULTS[@]}"}"; do case "$r" in *FAIL*) exit 1 ;; esac; done
exit 0
