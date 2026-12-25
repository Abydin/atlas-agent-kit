#!/usr/bin/env python3
"""
Atlas local TTS server - Kokoro (ONNX, CPU, $0, private), now PANTHEON-aware.

Exposes an OpenAI-compatible /v1/audio/speech endpoint so audio is generated
SERVER-SIDE (reliable on iOS) with ONE consistent voice per speaker. Each god has
a signature in voices.json (voice + tempo + ffmpeg FX); pass {"god": "athena"} to
speak as that god, or omit it to get Atlas (bm_daniel + bass). Atlas's chain:
warm bass undertone + ~4% pitch-drop for gravitas + a touch of clarity.

Run:   python3.11 $ATLAS_HOME/voice/tts_server.py
Bible: $ATLAS_HOME/voice/voices.json (gods + fx_profiles). Models in $ATLAS_HOME/voice/models/.
"""
import io
import json
import os
_ATLAS_HOME = os.environ.get("ATLAS_HOME") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import subprocess

import numpy as np
import soundfile as sf
from fastapi import FastAPI, Request, Response
from kokoro_onnx import Kokoro

_FMT = {
    "mp3": ("MP3", "audio/mpeg"),
    "wav": ("WAV", "audio/wav"),
    "pcm": ("WAV", "audio/wav"),
    "flac": ("FLAC", "audio/flac"),
    "opus": ("MP3", "audio/mpeg"),
    "aac": ("MP3", "audio/mpeg"),
}


def _supports_mp3():
    try:
        b = io.BytesIO()
        sf.write(b, np.zeros(16, dtype="float32"), 24000, format="MP3")
        return True
    except Exception:
        return False


MP3_OK = _supports_mp3()

BASE = os.path.join(_ATLAS_HOME, "voice", "models")
MODEL = os.path.join(BASE, "kokoro-v1.0.onnx")
VOICES = os.path.join(BASE, "voices-v1.0.bin")

CFG = json.load(open(os.path.join(_ATLAS_HOME, "voice", "voices.json")))
PROFILES = CFG["fx_profiles"]
GODS = CFG["gods"]

DEFAULT_GOD = os.environ.get("ATLAS_TTS_GOD", "atlas")
DEFAULT_VOICE = os.environ.get("ATLAS_TTS_VOICE", GODS.get("atlas", {}).get("voice", "bm_daniel"))
PORT = int(os.environ.get("ATLAS_TTS_PORT", "8880"))

FFMPEG = os.environ.get("ATLAS_FFMPEG_BIN", "/opt/homebrew/bin/ffmpeg")
FX_ON = os.environ.get("ATLAS_TTS_FX", "1") not in ("0", "false", "")


def _apply_fx(samples, sr, profile):
    """Run generated audio through the named ffmpeg profile from voices.json → mp3 bytes."""
    flt = PROFILES.get(profile, PROFILES.get("none", "anull")).format(sr=sr)
    wav = io.BytesIO()
    sf.write(wav, samples, sr, format="WAV")
    proc = subprocess.run(
        [FFMPEG, "-y", "-loglevel", "error", "-i", "pipe:0", "-af", flt, "-f", "mp3", "pipe:1"],
        input=wav.getvalue(),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    return proc.stdout if proc.returncode == 0 and proc.stdout else None


kokoro = Kokoro(MODEL, VOICES)
app = FastAPI(title="Atlas TTS (Kokoro, pantheon-aware)")


@app.get("/health")
def health():
    return {"ok": True, "default_god": DEFAULT_GOD, "fx": FX_ON, "gods": sorted(GODS.keys())}


@app.get("/v1/models")
def models():
    return {"object": "list", "data": [{"id": "kokoro", "object": "model"}]}


@app.post("/v1/audio/speech")
async def speech(req: Request):
    body = await req.json()
    text = (body.get("input") or "").strip()
    if not text:
        return Response(status_code=400, content="empty input")

    # resolve speaker: explicit god → its signature; else fall back to Atlas, with body overrides.
    god = (body.get("god") or DEFAULT_GOD).lower()
    gcfg = GODS.get(god) or GODS.get("atlas", {})
    voice = body.get("voice") or gcfg.get("voice") or DEFAULT_VOICE
    speed = float(body.get("speed", gcfg.get("speed", 1.0)))
    profile = body.get("fx_profile") or gcfg.get("fx", "bass")

    samples, sr = kokoro.create(text, voice=voice, speed=speed, lang="en-us")

    if FX_ON and body.get("fx", True):
        mp3 = _apply_fx(samples, sr, profile)
        if mp3:
            return Response(content=mp3, media_type="audio/mpeg")

    req_fmt = (body.get("response_format") or "mp3").lower()
    snd_fmt, mime = _FMT.get(req_fmt, ("MP3", "audio/mpeg"))
    if snd_fmt == "MP3" and not MP3_OK:
        snd_fmt, mime = "WAV", "audio/wav"
    buf = io.BytesIO()
    sf.write(buf, samples, sr, format=snd_fmt)
    return Response(content=buf.getvalue(), media_type=mime)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=os.environ.get("ATLAS_VOICE_HOST", "127.0.0.1"), port=PORT, log_level="warning")
