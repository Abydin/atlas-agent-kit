#!/usr/bin/env python3
"""
free_model - the $0 free-model call for distillation / summarization / view-population.

Routing (the user's rule): **OpenRouter free models are PRIMARY; local Ollama is the
FALLBACK for when there's no internet.** Switchable in config - `config/runtime.json`
`{"free_model_primary": "openrouter" | "ollama"}` (the Config room will expose this).
Never Claude - this is for free, $0 work only.

call(prompt) -> (text, source)  # source = which engine actually answered
"""
import os
_ATLAS_HOME = os.environ.get("ATLAS_HOME") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import re
import json
import urllib.request

import cooldowns  # t-308: per-model backoff memory + transient-error classification

CFG = os.path.join(_ATLAS_HOME, "config", "runtime.json")
KEYS = os.path.join(_ATLAS_HOME, "config", "keys.env")
POOL_PATH = os.environ.get(
    "ATLAS_FREE_MODEL_POOL_PATH", os.path.join(_ATLAS_HOME, "config", "free_model_pool.json"))
OPENROUTER = "https://openrouter.ai/api/v1/chat/completions"
OLLAMA = "http://127.0.0.1:11434/api/generate"
OLLAMA_MODEL = os.environ.get("ATLAS_FREE_OLLAMA_MODEL", "qwen3:8b")

# t-309: last-resort built-in default if config/free_model_pool.json is missing/
# corrupt -- so a bad pool file degrades to the old single-model behavior instead
# of crashing.
_BUILTIN_DEFAULT_POOL = ["openai/gpt-oss-20b:free"]


def _or_candidates():
    """Ordered list of OpenRouter model slugs to try, most-preferred first
    (t-309: ordered free-model pool + per-model cooldown, linear fallback --
    steals the FatihMakes/Mark-XXXIX-OR pattern, re-vetted against live
    OpenRouter data; see config/free_model_pool.json for the pool + sourcing).

    Precedence: an explicit override (ATLAS_FREE_OR_MODEL env, or runtime.json's
    `openrouter_model` from `atlas model <slug>`) is tried FIRST, then the
    configurable pool from config/free_model_pool.json as fallback rungs. This
    keeps the existing single-model override behavior (used by callers that want
    ONE specific model) while adding resilience: if that override -- or any pool
    entry -- is rate-limited, _openrouter() falls through to the next one instead
    of the whole call failing over to Ollama on a single 429.

    Fail-open: any read/parse error on the pool file, or an empty/invalid list,
    falls back to _BUILTIN_DEFAULT_POOL rather than raising."""
    override = os.environ.get("ATLAS_FREE_OR_MODEL")
    if not override:
        try:
            override = json.load(open(CFG)).get("openrouter_model")
        except Exception:
            override = None

    try:
        pool = json.load(open(POOL_PATH)).get("free_pool")
        if not isinstance(pool, list) or not pool:
            raise ValueError("empty or malformed free_pool")
    except Exception:
        pool = _BUILTIN_DEFAULT_POOL

    candidates = []
    if override:
        candidates.append(override)
    for m in pool:
        if m not in candidates:
            candidates.append(m)
    return candidates


def _key():
    k = os.environ.get("OPENROUTER_API_KEY")
    if k:
        return k
    try:
        for raw in open(KEYS):
            line = raw.strip()
            if line.startswith("export "):
                line = line[len("export "):]
            if line.startswith("OPENROUTER_API_KEY="):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    except OSError:
        pass
    return None


def primary():
    try:
        return json.load(open(CFG)).get("free_model_primary", "openrouter")
    except Exception:
        return "openrouter"


def _openrouter(prompt, temperature=0.3, max_tokens=400):
    key = _key()
    if not key:
        raise RuntimeError("no OPENROUTER_API_KEY")

    candidates = _or_candidates()
    # t-308 P1 + t-309: skip any candidate still inside its backoff cooldown
    # from a recent 429/capacity failure, so we don't re-probe a dead free
    # model on every call. Fail-open like router.py's candidate list: if
    # EVERY candidate is cooled down, don't hard-fail here -- try the full
    # list anyway, since a cooldown is a courtesy backoff, not a circuit
    # breaker, and a cooled-down model still answers most of the time.
    live = [c for c in candidates if not cooldowns.is_cooled_down(c)]
    if live:
        candidates = live

    last = None
    for model in candidates:
        body = json.dumps({
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            "temperature": temperature, "max_tokens": max_tokens,
        }).encode()
        req = urllib.request.Request(OPENROUTER, data=body, headers={
            "Authorization": f"Bearer {key}", "Content-Type": "application/json",
        })
        try:
            d = json.loads(urllib.request.urlopen(req, timeout=60).read())
        except urllib.error.HTTPError as e:
            body_text = cooldowns.safe_http_error_body(e)
            # t-308 P2: only cool down + advance to the next pool candidate on
            # a transient/capacity-shaped failure; a hard error (auth, bad
            # request, ...) propagates immediately -- retrying that across the
            # whole pool would just repeat the same failure N times.
            if cooldowns.is_transient_error(status=e.code, body=body_text):
                cooldowns.record_cooldown(model)
                last = e
                continue
            raise
        cooldowns.clear_cooldown(model)
        return d["choices"][0]["message"]["content"]

    # Whole pool exhausted (every candidate transiently failed) -- fail soft:
    # raise so call()'s existing try/except falls through to Ollama, never
    # crashes the caller.
    raise RuntimeError(f"all {len(candidates)} OpenRouter pool candidates "
                        f"rate-limited/failed: {last}")


def _ollama(prompt, temperature=0.3, **_):
    body = json.dumps({
        "model": OLLAMA_MODEL, "prompt": prompt + " /no_think", "stream": False,
        "options": {"temperature": temperature},
    }).encode()
    req = urllib.request.Request(OLLAMA, data=body, headers={"Content-Type": "application/json"})
    out = json.loads(urllib.request.urlopen(req, timeout=120).read())["response"]
    return re.sub(r"<think>.*?</think>", "", out, flags=re.DOTALL)


def call(prompt, temperature=0.3, max_tokens=400):
    """Try the configured primary free model; fall back to the other (e.g. offline → Ollama)."""
    order = ["openrouter", "ollama"] if primary() == "openrouter" else ["ollama", "openrouter"]
    last = None
    for src in order:
        try:
            fn = _openrouter if src == "openrouter" else _ollama
            txt = fn(prompt, temperature=temperature, max_tokens=max_tokens)
            if txt and txt.strip():
                return txt.strip(), src
        except Exception as e:  # noqa: BLE001
            last = e
            continue
    raise RuntimeError(f"all free models failed: {last}")


if __name__ == "__main__":
    t, s = call("Reply with exactly: FREE_MODEL_OK")
    print(f"[{s}] {t[:80]}")
