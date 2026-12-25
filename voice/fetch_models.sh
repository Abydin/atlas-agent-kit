#!/bin/bash
# Resilient fetch for Kokoro ONNX model + voices.
# The line stalls mid-transfer (alive but 0 B/s), which plain curl --retry won't
# recover from. --speed-limit/--speed-time aborts a dead transfer so the retry
# loop reconnects; -C - resumes from bytes already on disk. Loops until each
# file is fully pulled (curl exit 0, or 33/416 = already complete).
set -u
ATLAS_HOME="${ATLAS_HOME:-$(cd "$(dirname "$0")/.." && pwd)}"
mkdir -p "${ATLAS_HOME}/voice/models"
cd "${ATLAS_HOME}/voice/models"
GH="https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"

fetch() {
  local name="$1"
  while true; do
    curl -L -C - --speed-limit 1024 --speed-time 30 --retry 50 --retry-delay 5 \
      -o "$name" "$GH/$name"
    rc=$?
    if [ $rc -eq 0 ] || [ $rc -eq 33 ] || [ $rc -eq 416 ]; then
      echo "DONE $name ($(du -h "$name" | cut -f1))"; return 0
    fi
    echo "RETRY $name (curl exit $rc, have $(du -h "$name" 2>/dev/null | cut -f1))"
    sleep 3
  done
}

fetch kokoro-v1.0.onnx
fetch voices-v1.0.bin
echo "ALL MODELS DONE: $(du -h kokoro-v1.0.onnx voices-v1.0.bin | tr '\n' ' ')"
