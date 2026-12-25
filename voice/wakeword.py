#!/usr/bin/env python3
"""
Atlas wake-word daemon - listens for "atlas" using the custom-trained ONNX model,
then captures the follow-up utterance and routes it through the voice pipeline.

Pipeline:
  mic -> openwakeword (atlas.onnx) -> chime -> record utterance (silence-VAD)
       -> faster-whisper STT (port 8881) -> cockpit /api/chat/send (port 8444)

Run in the FOREGROUND first to grant macOS mic permission:
    /opt/homebrew/bin/python3.11 $ATLAS_HOME/voice/wakeword.py

Once reliable, run it under your platform's service manager (launchd, systemd).
"""

import os
import io
import json
import subprocess
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

import numpy as np
import sounddevice as sd
import soundfile as sf
from openwakeword.model import Model

MODEL_PATH = os.environ.get("ATLAS_WAKEWORD_MODEL") or os.path.join(
    os.environ.get("ATLAS_HOME") or os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "voice", "models", "atlas.onnx")
SAMPLE_RATE = 16000
CHUNK_SIZE  = 1280    # 80ms frame - openWakeWord's required input size
THRESHOLD   = 0.5
COOLDOWN    = 2.0     # minimum seconds between consecutive wake events

STATE_PORT    = 8882
STT_URL       = "http://127.0.0.1:8881/v1/audio/transcriptions"
CHAT_URL      = "http://127.0.0.1:8444/api/chat/send"
TTS_URL       = "http://127.0.0.1:8880/v1/audio/speech"
CHIME         = "/System/Library/Sounds/Tink.aiff"
REPLY_TIMEOUT = 90.0   # seconds to wait for Atlas's response

MAX_RECORD_SECS      = 8.0
SILENCE_SECS         = 1.2   # stop recording after this long with no speech
SILENCE_RMS_THRESH   = 150   # int16 RMS below this counts as silence


# ---- shared wake state (read by the HTTP state server) ------------------
_state: dict = {"phase": "idle", "heard": "", "reply": ""}
_state_lock = threading.Lock()

def _set_state(**kw):
    with _state_lock:
        _state.update(kw)

# ---- tiny state HTTP server on port 8882 --------------------------------
class _StateHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/state":
            with _state_lock:
                body = json.dumps(_state).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(body)
        elif self.path.startswith("/set?"):
            # debug: /set?phase=listening&heard=hello
            import urllib.parse
            params = dict(urllib.parse.parse_qsl(self.path.split("?", 1)[1]))
            _set_state(**params)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(b'{"ok":true}')
        else:
            self.send_response(404); self.end_headers()
    def log_message(self, *_):
        pass

def _start_state_server():
    srv = HTTPServer(("127.0.0.1", STATE_PORT), _StateHandler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()

# ---- focus the cockpit browser window -----------------------------------
def _focus_cockpit():
    script = '''
    tell application "Google Chrome"
        activate
        set found to false
        repeat with w in windows
            repeat with t in tabs of w
                if URL of t contains "8444" then
                    set active tab index of w to index of t
                    set index of w to 1
                    set found to true
                    exit repeat
                end if
            end repeat
            if found then exit repeat
        end repeat
    end tell
    '''
    try:
        subprocess.Popen(["osascript", "-e", script],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception:
        pass

def _chime():
    try:
        subprocess.run(["afplay", CHIME], check=False, timeout=3)
    except Exception:
        pass


def _rms(chunk: np.ndarray) -> float:
    return float(np.sqrt(np.mean(chunk.astype(np.float32) ** 2)))


def _record_utterance() -> bytes:
    """Open a fresh InputStream and record until silence or MAX_RECORD_SECS."""
    max_chunks     = int(MAX_RECORD_SECS * SAMPLE_RATE / CHUNK_SIZE)
    silence_needed = int(SILENCE_SECS   * SAMPLE_RATE / CHUNK_SIZE)
    frames: list[np.ndarray] = []
    silent_run = 0

    with sd.InputStream(samplerate=SAMPLE_RATE, blocksize=CHUNK_SIZE,
                        channels=1, dtype="int16") as stream:
        for _ in range(max_chunks):
            chunk, _ = stream.read(CHUNK_SIZE)
            audio = chunk[:, 0]
            frames.append(audio.copy())
            if _rms(audio) < SILENCE_RMS_THRESH:
                silent_run += 1
                if silent_run >= silence_needed:
                    break
            else:
                silent_run = 0

    if not frames:
        return b""
    pcm = np.concatenate(frames)
    buf = io.BytesIO()
    sf.write(buf, pcm, SAMPLE_RATE, format="WAV", subtype="PCM_16")
    return buf.getvalue()


_WHISPER_HALLUCINATIONS = {
    "thank you for listening",
    "thank you for watching",
    "thanks for watching",
    "thanks for listening",
    "please subscribe",
    "like and subscribe",
    "see you next time",
    "bye bye",
}

def _transcribe(wav_bytes: bytes) -> str:
    try:
        req = urllib.request.Request(
            STT_URL,
            data=wav_bytes,
            headers={"Content-Type": "audio/wav"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=15) as r:
            text = json.loads(r.read()).get("text", "").strip()
        if text.rstrip(".!?,").lower() in _WHISPER_HALLUCINATIONS:
            print(f"[wakeword] STT hallucination dropped: {text!r}", flush=True)
            return ""
        return text
    except Exception as exc:
        print(f"[wakeword] STT error: {exc}", file=sys.stderr, flush=True)
        return ""


TMUX_BIN = os.environ.get("TMUX_BIN", "/opt/homebrew/bin/tmux")
ATLAS_SESSION = "atlas"


def _capture_pane(lines: int = 300) -> str:
    """Read the last N lines of the atlas tmux pane directly - no HTTP overhead."""
    try:
        r = subprocess.run(
            [TMUX_BIN, "capture-pane", "-t", ATLAS_SESSION, "-p", "-J", "-S", f"-{lines}"],
            capture_output=True, text=True, timeout=5,
        )
        return r.stdout
    except Exception:
        return ""


def _send_and_wait(text: str) -> str:
    """Send message directly to tmux then poll the raw pane for the Atlas reply.

    Bypasses both the cockpit transcript API (which has dedup issues) and the
    HTTP polling race. Instead:
      1. Snapshot the current pane to record the 'send marker' position.
      2. Send the text + Enter.
      3. Re-capture the pane and look for a ⏺ line that appears AFTER the
         ❯ {text} input line we just submitted.
    """
    pane_before = _capture_pane(500)

    try:
        subprocess.run(
            [TMUX_BIN, "send-keys", "-t", ATLAS_SESSION, "-l", "--", text],
            check=True, timeout=5,
        )
        time.sleep(0.15)
        subprocess.run(
            [TMUX_BIN, "send-keys", "-t", ATLAS_SESSION, "Enter"],
            check=True, timeout=5,
        )
        print(f"[wakeword] sent via tmux: {text!r}", flush=True)
    except Exception as exc:
        print(f"[wakeword] tmux send error: {exc}", file=sys.stderr, flush=True)
        return ""

    # Use a stable 'anchor' - the last line of pane_before. After the send,
    # anything appearing AFTER that anchor in the new pane is fresh content.
    # We look for the first ⏺ line that appears after the anchor.
    anchor_lines = pane_before.rstrip().split("\n")
    # Use the last non-empty line as the anchor marker.
    anchor = next((l for l in reversed(anchor_lines) if l.strip()), "")

    deadline = time.monotonic() + REPLY_TIMEOUT
    tick = 0
    while time.monotonic() < deadline:
        time.sleep(2.0)
        tick += 1
        pane = _capture_pane(500)
        lines = pane.split("\n")

        # Find anchor position in the new pane.
        anchor_idx = -1
        if anchor:
            for i in range(len(lines) - 1, -1, -1):
                if anchor in lines[i]:
                    anchor_idx = i
                    break

        # Collect ⏺ lines that appear after the anchor.
        reply_lines: list[str] = []
        search_from = anchor_idx + 1 if anchor_idx >= 0 else 0
        in_reply = False
        for line in lines[search_from:]:
            t = line.strip()
            if not t:
                if in_reply:
                    reply_lines.append("")
                continue
            if t.startswith("⏺"):
                in_reply = True
                reply_lines.append(t.replace("⏺", "").strip())
            elif t.startswith("❯") or t.startswith("✻") or t.startswith("·"):
                if in_reply:
                    break  # new user turn or spinner - reply is done
                in_reply = False
            elif in_reply:
                reply_lines.append(t)

        # Check if reply is stable (not still being generated).
        busy = any(
            ("✻" in l or "esc to interrupt" in l.lower())
            for l in lines[-6:]
        )

        reply_text = "\n".join(reply_lines).strip()
        if tick % 5 == 0:
            print(f"[wakeword] poll tick={tick} busy={busy} reply_chars={len(reply_text)}", flush=True)

        if reply_text and not busy:
            # One extra tick to confirm stream is done.
            time.sleep(2.0)
            pane2 = _capture_pane(200)
            busy2 = any(
                ("✻" in l or "esc to interrupt" in l.lower())
                for l in pane2.split("\n")[-6:]
            )
            if not busy2:
                return reply_text

    print(f"[wakeword] reply timeout after {tick} ticks", flush=True)
    return ""


def _clean_for_speech(text: str) -> str:
    """Strip markdown and tool-call noise so Kokoro doesn't read punctuation aloud."""
    import re
    # drop tool call blocks: Bash(...) ⎿ ... lines
    text = re.sub(r'(Bash|Read|Edit|Write|Grep|Glob)\(.*?\)', '', text, flags=re.DOTALL)
    text = re.sub(r'⎿.*', '', text)
    # drop code fences
    text = re.sub(r'```.*?```', '', text, flags=re.DOTALL)
    text = re.sub(r'`[^`]+`', '', text)
    # drop markdown bold/italic/headers
    text = re.sub(r'\*{1,3}([^*]+)\*{1,3}', r'\1', text)
    text = re.sub(r'^#{1,6}\s+', '', text, flags=re.MULTILINE)
    # drop markdown links
    text = re.sub(r'\[([^\]]+)\]\([^\)]+\)', r'\1', text)
    # collapse leftover symbols and extra whitespace
    text = re.sub(r'[---]{2,}', ' ', text)
    text = re.sub(r'\n{2,}', ' ', text)
    text = re.sub(r'\s+', ' ', text)
    return text.strip()


def _speak(text: str):
    """Strip markdown, send to Kokoro TTS, play back via afplay."""
    import tempfile, os
    text = _clean_for_speech(text)
    if not text:
        return
    try:
        body = json.dumps({"input": text, "god": "atlas"}).encode()
        req = urllib.request.Request(
            TTS_URL, data=body,
            headers={"Content-Type": "application/json"}, method="POST",
        )
        with urllib.request.urlopen(req, timeout=30) as r:
            audio = r.read()
        if not audio:
            return
        # write to tmp file and play with afplay
        suffix = ".mp3" if audio[:3] == b"ID3" or audio[:2] == b"\xff\xfb" else ".wav"
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as f:
            f.write(audio)
            path = f.name
        try:
            subprocess.run(["afplay", path], check=False, timeout=60)
        finally:
            try:
                os.unlink(path)
            except OSError:
                pass
    except Exception as exc:
        print(f"[wakeword] TTS error: {exc}", file=sys.stderr, flush=True)


def _handle_wake():
    """Runs in a background thread so the main stream callback stays non-blocking."""
    _set_state(phase="listening", heard="", reply="")
    _focus_cockpit()
    _chime()
    wav = _record_utterance()
    if len(wav) < 1000:
        print("[wakeword] no audio captured after wake", flush=True)
        _set_state(phase="idle")
        return
    _set_state(phase="transcribing")
    text = _transcribe(wav)
    if not text:
        print("[wakeword] nothing transcribed after wake", flush=True)
        _set_state(phase="idle")
        return
    print(f"[wakeword] heard: {text!r}", flush=True)
    _set_state(phase="waiting", heard=text)
    reply = _send_and_wait(text)
    if reply:
        print(f"[wakeword] speaking reply ({len(reply)} chars)", flush=True)
        _set_state(phase="speaking", reply=reply)
        _speak(reply)
    else:
        print("[wakeword] no reply to speak", flush=True)
    _set_state(phase="idle")


_start_state_server()
print("[wakeword] loading atlas.onnx...", flush=True)
oww = Model(wakeword_models=[MODEL_PATH], inference_framework="onnx")
print("[wakeword] ready - say 'atlas' (Ctrl+C to stop)", flush=True)

last_fire = 0.0
_handling = False  # guard against overlapping wake handlers


def _on_audio(indata, frames, time_info, status):
    global last_fire, _handling
    if status:
        print(f"[wakeword] stream: {status}", file=sys.stderr, flush=True)
    audio = indata[:, 0].astype(np.int16)
    preds = oww.predict(audio)
    score = preds.get("atlas", 0.0)
    now = time.monotonic()
    if score > THRESHOLD and (now - last_fire) > COOLDOWN and not _handling:
        last_fire = now
        _handling = True
        print(f"[wakeword] WAKE score={score:.3f}", flush=True)

        def _run():
            global _handling
            try:
                _handle_wake()
            finally:
                _handling = False

        threading.Thread(target=_run, daemon=True).start()


try:
    with sd.InputStream(
        samplerate=SAMPLE_RATE,
        blocksize=CHUNK_SIZE,
        channels=1,
        dtype="int16",
        callback=_on_audio,
    ):
        while True:
            time.sleep(0.5)
except KeyboardInterrupt:
    print("\n[wakeword] stopped", flush=True)
except Exception as exc:
    print(f"[wakeword] fatal: {exc}", file=sys.stderr, flush=True)
    sys.exit(1)
