#!/usr/bin/env python3
"""
Slice 1 of the Atlas wake-word build: prove openWakeWord's pretrained
"Hey Atlas" model fires reliably on this Mac before wiring it into the full
capture -> STT -> spine -> TTS chain.

Run in the FOREGROUND first (not via launchd) so macOS's microphone permission
prompt has a real, interactive process to attach to:

    /opt/homebrew/bin/python3.11 $ATLAS_HOME/voice/wakeword_test.py

Say "Hey Atlas" a few times. Each detection prints a line with its score and
plays the system "Tink" sound via afplay as an audible confirmation. Ctrl+C to
stop. Once this is reliable in the foreground, the same detection loop moves
into a launchd daemon (com.atlas.wakeword) -- that's where mic-access-under-
launchd, the real open question, gets tested next.
"""
import subprocess
import sys
import time

import numpy as np
import sounddevice as sd
from openwakeword.model import Model

SAMPLE_RATE = 16000
CHUNK_SIZE = 1280  # 80ms at 16kHz, openWakeWord's expected frame size
THRESHOLD = 0.5
COOLDOWN_SECONDS = 2.0

print("[wakeword-test] loading hey_jarvis model...", flush=True)
model = Model(wakeword_models=["hey_jarvis"], inference_framework="onnx")
print("[wakeword-test] listening -- say 'Hey Atlas' (Ctrl+C to stop)", flush=True)

last_fire = 0.0


def on_audio(indata, frames, time_info, status):
    global last_fire
    if status:
        print(f"[wakeword-test] stream status: {status}", file=sys.stderr, flush=True)
    audio = indata[:, 0].astype(np.int16)
    predictions = model.predict(audio)
    score = predictions.get("hey_jarvis", 0.0)
    now = time.monotonic()
    if score > THRESHOLD and (now - last_fire) > COOLDOWN_SECONDS:
        last_fire = now
        print(f"[wakeword-test] DETECTED hey_jarvis score={score:.3f}", flush=True)
        try:
            subprocess.run(
                ["afplay", "/System/Library/Sounds/Tink.aiff"],
                check=False,
                timeout=3,
            )
        except Exception as exc:  # noqa: BLE001
            print(f"[wakeword-test] chime failed: {exc}", file=sys.stderr, flush=True)


try:
    with sd.InputStream(
        samplerate=SAMPLE_RATE,
        blocksize=CHUNK_SIZE,
        channels=1,
        dtype="int16",
        callback=on_audio,
    ):
        while True:
            time.sleep(0.5)
except KeyboardInterrupt:
    print("\n[wakeword-test] stopped", flush=True)
except Exception as exc:  # noqa: BLE001
    print(f"[wakeword-test] mic/stream error: {exc}", file=sys.stderr, flush=True)
    sys.exit(1)
