#!/usr/bin/env bash
# Tests for install.sh. No network, no sudo, never touches the real HOME or ~/.claude.
#   bash tests/install/test_install.sh
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); printf 'ok   %s\n' "$1"; }
bad() { FAIL=$((FAIL + 1)); printf 'FAIL %s\n' "$1"; }
check() { # check "name" command...
  local name="$1"; shift
  if "$@" >/dev/null 2>&1; then ok "$name"; else bad "$name"; fi
}

# a throwaway copy of the tracked files, so nothing here can touch the real checkout
COPY="$WORK/repo"
mkdir -p "$COPY"
if [ -d "$SRC/.git" ] && command -v git >/dev/null 2>&1; then
  ( cd "$SRC" && git ls-files -z --cached --others --exclude-standard | tar --null -T - -cf - ) | tar -xf - -C "$COPY"
else
  tar -C "$SRC" --exclude=node_modules --exclude=.next --exclude=.venv --exclude=.git -cf - . | tar -xf - -C "$COPY"
fi

snapshot() { ( cd "$1" && find . -path ./cockpit/node_modules -prune -o -print | LC_ALL=C sort | while read -r f; do
  if [ -f "$f" ]; then printf '%s %s\n' "$f" "$(shasum -a 256 < "$f")"; else printf '%s\n' "$f"; fi; done ); }

# 1. shellcheck, when available
if command -v shellcheck >/dev/null 2>&1; then
  check "shellcheck install.sh" shellcheck -x "$SRC/install.sh"
  check "shellcheck test script" shellcheck -x "$SRC/tests/install/test_install.sh"
else
  echo "skip shellcheck (not installed)"
fi
check "bash -n install.sh" bash -n "$SRC/install.sh"
check "--help prints usage" bash -c "'$COPY/install.sh' --help | grep -q -- --dry-run"
check "unknown flag is rejected" bash -c "! '$COPY/install.sh' --bogus"

# 2. --dry-run changes nothing and says what it would do
H1="$WORK/home1"; mkdir -p "$H1"
before="$(snapshot "$COPY")"
out="$(cd "$COPY" && HOME="$H1" OPENROUTER_API_KEY=sk-test-sentinel-1234567890 bash ./install.sh --dry-run --yes --wire-claude 2>&1)" || true
after="$(snapshot "$COPY")"
[ "$before" = "$after" ] && ok "--dry-run leaves the repo byte-identical" || bad "--dry-run leaves the repo byte-identical"
check "--dry-run created no .env" test ! -e "$COPY/.env"
check "--dry-run created no .venv" test ! -e "$COPY/.venv"
check "--dry-run created no .claude in HOME" test ! -e "$H1/.claude"
case "$out" in *"[dry-run]"*) ok "--dry-run prints its actions" ;; *) bad "--dry-run prints its actions" ;; esac
case "$out" in *sk-test-sentinel*) bad "--dry-run never echoes a key" ;; *) ok "--dry-run never echoes a key" ;; esac

# 3. Claude wiring round trip in a temp HOME
H2="$WORK/home2"; mkdir -p "$H2/.claude"
printf '{\n  "model": "keep-me"\n}\n' > "$H2/.claude/settings.json"
orig="$(shasum -a 256 < "$H2/.claude/settings.json")"
REAL_SET="$HOME/.claude/settings.json"
real_before="absent"; [ -e "$REAL_SET" ] && real_before="$(shasum -a 256 < "$REAL_SET")"
( cd "$COPY" && HOME="$H2" bash ./install.sh --wire-claude --claude-only --yes >"$WORK/wire.out" 2>&1 )
check "wire adds hooks" grep -q '"PreToolUse"' "$H2/.claude/settings.json"
check "wire keeps existing keys" grep -q keep-me "$H2/.claude/settings.json"
check "wire made a backup" test -f "$H2/.claude/settings.json.atlas-agent-kit.bak"
check "wire output names the temp HOME" grep -q "$H2" "$WORK/wire.out"
( cd "$COPY" && HOME="$H2" bash ./install.sh --wire-claude --claude-only --yes >"$WORK/wire2.out" 2>&1 )
check "second wire is a no-op" grep -q "already wired" "$WORK/wire2.out"
( cd "$COPY" && HOME="$H2" bash ./install.sh --uninstall --yes >"$WORK/un.out" 2>&1 )
[ "$(shasum -a 256 < "$H2/.claude/settings.json")" = "$orig" ] && ok "uninstall restores the original bytes" || bad "uninstall restores the original bytes"
check "uninstall removed the manifest" test ! -e "$H2/.claude/settings.json.atlas-agent-kit.json"
real_after="absent"; [ -e "$REAL_SET" ] && real_after="$(shasum -a 256 < "$REAL_SET")"
[ "$real_before" = "$real_after" ] && ok "the real ~/.claude/settings.json is untouched" || bad "the real ~/.claude/settings.json is untouched"

# 4. a real run against stub tools: .env, venv, idempotency, no key leakage
STUBS="$WORK/stubs"; mkdir -p "$STUBS"
for n in git ffmpeg yt-dlp cliclick tmux npx; do printf '#!/bin/sh\nexit 0\n' > "$STUBS/$n"; done
printf '#!/bin/sh\necho 22\n' > "$STUBS/node"
cat > "$STUBS/python3" <<'PYSTUB'
#!/bin/sh
if [ "$1" = "-m" ] && [ "$2" = "venv" ]; then
  mkdir -p "$3/bin"
  printf '#!/bin/sh\nexit 1\n' > "$3/bin/python"
  chmod +x "$3/bin/python"
fi
exit 0
PYSTUB
chmod +x "$STUBS"/*
H3="$WORK/home3"; mkdir -p "$H3"
run_real() { ( cd "$COPY" && HOME="$H3" PATH="$STUBS:/usr/bin:/bin" OPENROUTER_API_KEY=sk-test-sentinel-1234567890 bash ./install.sh --yes 2>&1 ); }
out1="$(run_real)" || true
case "$out1" in *"Skipping the optional Python extras"*) ok "extras are opt-in by default" ;; *) bad "extras are opt-in by default" ;; esac
check ".env was created" test -f "$COPY/.env"
mode="$(stat -f '%Lp' "$COPY/.env" 2>/dev/null || stat -c '%a' "$COPY/.env")"
[ "$mode" = "600" ] && ok ".env is mode 0600" || bad ".env is mode 0600 (got $mode)"
check ".env has no key" bash -c "! grep -q 'sk-test' '$COPY/.env'"
check ".env matches the example" diff -q "$COPY/.env" "$COPY/.env.example"
check ".venv was created" test -x "$COPY/.venv/bin/python"
case "$out1" in *sk-test-sentinel*) bad "real run never echoes a key" ;; *) ok "real run never echoes a key" ;; esac
printf 'MY_EDIT=1\n' >> "$COPY/.env"
chmod 644 "$COPY/.env"
out2="$(run_real)" || true
check "second run keeps user edits in .env" grep -q MY_EDIT=1 "$COPY/.env"
mode="$(stat -f '%Lp' "$COPY/.env" 2>/dev/null || stat -c '%a' "$COPY/.env")"
[ "$mode" = "600" ] && ok "second run restores mode 0600" || bad "second run restores mode 0600"
case "$out2" in *"already exists"*) ok "second run reports existing files" ;; *) bad "second run reports existing files" ;; esac
check "no sudo anywhere in install.sh" bash -c "! grep -v '^ *#' '$SRC/install.sh' | grep -E '(^|[ ;|&(])sudo ' | grep -v 'say '"
check "no curl or wget pipe in install.sh" bash -c "! grep -v '^ *#' '$SRC/install.sh' | grep -E '(curl|wget)'"
check "no eval in install.sh" bash -c "! grep -v '^ *#' '$SRC/install.sh' | grep -E '(^|[ ;])eval '"

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
