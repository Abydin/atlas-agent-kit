#!/bin/bash
# Spike: can we drive the interactive 'atlas' tmux session AND read a real reply back?
# Informational only - decides the Phase 2 Chat path (session-bridge vs free-web fallback).
#
# Uses a differing-answer probe: we ask a math question whose ANSWER (437) appears
# nowhere in the prompt we send. Finding 437 in the pane proves Atlas processed and
# replied - not just that our own input echoed back (the weakness of a fixed-marker probe).
set -uo pipefail
TMUX=/opt/homebrew/bin/tmux   # the atlas session runs under the homebrew tmux server
SESSION=atlas
ANSWER=437                     # 23 * 19, not present anywhere in the prompt below

$TMUX ls 2>/dev/null | grep -q "^${SESSION}:" || { echo "no '$SESSION' tmux session - open the web terminal (:8443) in a browser first so ttyd creates the session, then re-run"; exit 2; }

# IMPORTANT: send the text and the Enter as SEPARATE send-keys calls. Bundling them
# ("... Enter" in one call) races the claude TUI and the message never submits - the
# text just sits in the input box. Send text, pause, then a standalone Enter.
$TMUX send-keys -t "$SESSION" "Spike probe - reply with ONLY the number, nothing else: what is twenty-three multiplied by nineteen?"
sleep 1.5
$TMUX send-keys -t "$SESSION" Enter
sleep 35   # give Atlas (Opus) time to think + respond

echo "=== pane (last 60 lines, incl. scrollback) ==="
$TMUX capture-pane -t "$SESSION" -p -S -60 | tail -60
echo "=== answer ($ANSWER) present in the reply? ==="
$TMUX capture-pane -t "$SESSION" -p -S -200 | grep -q "$ANSWER" \
  && echo "BRIDGE WORKS (Atlas processed + replied -> $ANSWER found) -> Phase 2 Chat = session-bridge" \
  || echo "answer not found -> reply not cleanly readable -> Phase 2 Chat = free-web 'atlas ask' fallback"
