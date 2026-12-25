#!/usr/bin/env python3
"""
Atlas local STT server - faster-whisper (CPU, $0, private).

The mirror of tts_server.py. The cockpit Voice view POSTs recorded mic audio here
when the STT engine is set to "Local" (instead of the browser Web Speech API, which
sends audio to Google). Local Whisper = private, offline, and stronger on names/accents.

Run:   python3.11 $ATLAS_HOME/voice/stt_server.py
Model: faster-whisper auto-downloads ATLAS_STT_MODEL (default base.en) to the HF cache
       on first start. base.en is a good speed/accuracy balance on a 16GB Mac CPU.
Audio is sent as the raw request body (any browser MediaRecorder container - webm/opus);
faster-whisper decodes via its bundled PyAV, so no system ffmpeg is required.
"""
import os
import tempfile

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from faster_whisper import WhisperModel

MODEL_SIZE = os.environ.get("ATLAS_STT_MODEL", "base.en")
PORT = int(os.environ.get("ATLAS_STT_PORT", "8881"))

# int8 on CPU is fast + light; model loads once and stays warm.
model = WhisperModel(MODEL_SIZE, device="cpu", compute_type="int8")
app = FastAPI(title="Atlas STT (faster-whisper)")


@app.get("/health")
def health():
    return {"ok": True, "model": MODEL_SIZE}


@app.post("/v1/audio/transcriptions")
async def transcribe(req: Request):
    data = await req.body()
    if not data:
        return JSONResponse({"text": "", "error": "empty"}, status_code=400)
    with tempfile.NamedTemporaryFile(suffix=".webm", delete=False) as f:
        f.write(data)
        path = f.name
    try:
        segments, _ = model.transcribe(path, language="en", vad_filter=True)
        text = " ".join(s.text.strip() for s in segments).strip()
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"text": "", "error": str(e)[:200]}, status_code=500)
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass
    return JSONResponse({"text": text})


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=os.environ.get("ATLAS_VOICE_HOST", "127.0.0.1"), port=PORT, log_level="warning")
