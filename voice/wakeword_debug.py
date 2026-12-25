#!/usr/bin/env python3
"""Print live atlas model scores. Run, speak "atlas", watch the numbers."""
import os
import sys, time
import numpy as np
import sounddevice as sd
from openwakeword.model import Model

MODEL_PATH = os.environ.get("ATLAS_WAKEWORD_MODEL") or os.path.join(
    os.environ.get("ATLAS_HOME") or os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "voice", "models", "atlas.onnx")
SAMPLE_RATE = 16000
CHUNK_SIZE  = 1280

print("loading...", flush=True)
oww = Model(wakeword_models=[MODEL_PATH], inference_framework="onnx")
print("say 'atlas' - scores print when > 0.05 (Ctrl+C to stop)\n", flush=True)

def _on_audio(indata, frames, time_info, status):
    audio = indata[:, 0].astype(np.int16)
    preds = oww.predict(audio)
    score = preds.get("atlas", 0.0)
    if score > 0.05:
        bar = "#" * int(score * 40)
        print(f"  atlas={score:.4f}  {bar}", flush=True)

try:
    with sd.InputStream(samplerate=SAMPLE_RATE, blocksize=CHUNK_SIZE,
                        channels=1, dtype="int16", callback=_on_audio):
        while True:
            time.sleep(0.5)
except KeyboardInterrupt:
    print("\nstopped")
