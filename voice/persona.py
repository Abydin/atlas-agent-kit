#!/usr/bin/env python3
"""
Atlas pantheon persona helper - the TEXT-character layer.

Two jobs:
  1. get_prompt(god)      -> the god's character prompt, to PREPEND as the
                             system/persona message when Atlas dispatches it.
                             Pure text-shaping; engine-independent; works today.
  2. wrap_ssml(god, text) -> wrap a god's reply in its SSML template, mapping
                             punctuation (…, -, ALL-CAPS) to prosody breaks /
                             emphasis. For SSML engines (ElevenLabs / Polly /
                             Google) ONLY. Atlas's live TTS is Kokoro, which
                             does NOT consume SSML - so this is the spec / a
                             ready path if an SSML engine is ever added, not the
                             current playback route.

Data: voice/character_prompts.json (prompts + ssml_templates).
Soul/audio bible (Kokoro voice + fx): voice/voices.json.
"""
import json
import os
import re

_DATA_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "character_prompts.json")

with open(_DATA_PATH, encoding="utf-8") as _f:
    _DATA = json.load(_f)

PROMPTS = _DATA["prompts"]
SSML = _DATA["ssml_templates"]


def gods():
    """All gods that have a character prompt."""
    return sorted(PROMPTS)


def get_prompt(god):
    """The character prompt for `god` (case-insensitive). Raises KeyError if unknown."""
    return PROMPTS[god.lower().strip()]


def wrap_ssml(god, text):
    """
    Wrap `text` in `god`'s SSML template, applying its punctuation->prosody rules.

    NOTE: produces SSML for engines that support it (ElevenLabs / Amazon Polly /
    Google TTS). Kokoro (Atlas's current TTS) ignores SSML - do not feed this to
    the live /v1/audio/speech endpoint. Returns plain `text` wrapped in <speak> if
    the god has no template.
    """
    g = god.lower().strip()
    tpl = SSML.get(g)
    if not tpl:
        return f"<speak>{text}</speak>"

    rules = tpl.get("rules", {})
    out = text

    # ALL-CAPS words (>=2 chars) -> strong emphasis
    out = re.sub(r"\b([A-Z]{2,})\b", r'<emphasis level="strong">\1</emphasis>', out)

    # ellipsis (one or more '.'-dots or unicode …) -> the god's ellipsis break
    ell = rules.get("ellipsis")
    if ell:
        out = re.sub(r"…+|\.{3,}", f" {ell} ", out)

    # em/double dash -> the god's dash break (fall back to a short break)
    dash = rules.get("dash", '<break time="100ms"/>')
    out = re.sub(r"\s*[--]{1,2}\s*", f" {dash} ", out)

    # sentence period -> the god's period break (only if defined; keep the '.')
    per = rules.get("period")
    if per:
        out = re.sub(r"\.(\s+)", f". {per}\\1", out)

    out = re.sub(r"\s{2,}", " ", out).strip()
    return tpl["template"].replace("{text}", out)


if __name__ == "__main__":
    import sys

    if len(sys.argv) >= 3 and sys.argv[1] == "ssml":
        print(wrap_ssml(sys.argv[2], " ".join(sys.argv[3:]) or "Hello. This is a TEST… of the voice-really."))
    elif len(sys.argv) >= 2 and sys.argv[1] in PROMPTS:
        print(get_prompt(sys.argv[1]))
    else:
        print(f"{len(gods())} gods: {', '.join(gods())}")
        print("\nUsage:")
        print("  python3 persona.py <god>              # print the character prompt")
        print('  python3 persona.py ssml <god> "text"  # wrap text as SSML')
