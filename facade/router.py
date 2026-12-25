#!/usr/bin/env python3
"""
Atlas model ROUTER - the switchboard logic.
Reads config/models.json and picks a model by intent + availability across FOUR
access modes: local (Ollama) · free-web (free cloud) · online (subscription) · api (per-token).

  route(intent, capped=False, spend_ok=False) -> chosen model dict + reason
  call(model, prompt)                          -> dispatch (local works now; others need keys)

Availability: local + online are always available; api/free-web only if their
auth_env key is set in the environment. STATUS: route() runnable now (pure logic);
call() does local for real, flags the rest as "needs <KEY>".
"""
import os, json, datetime, urllib.request
_ATLAS_HOME = os.environ.get("ATLAS_HOME") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

import cooldowns  # t-308: per-model backoff memory + transient-error classification

REG = os.path.join(_ATLAS_HOME, "config", "models.json")
RUNTIME = os.path.join(_ATLAS_HOME, "config", "runtime.json")
KEYS = os.path.join(_ATLAS_HOME, "config", "keys.env")


def _load_keys_env():
    """Load config/keys.env into os.environ (without overriding already-set vars) so
    free-web/api models become _available without the caller pre-exporting keys. This
    is why `atlas capped on` actually routes to OpenRouter, not just to local."""
    try:
        with open(KEYS) as f:
            for raw in f:
                line = raw.strip()
                if not line or line.startswith("#"):
                    continue
                if line.startswith("export "):
                    line = line[len("export "):]
                if "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k, v = k.strip(), v.strip().strip('"').strip("'")
                if k and k not in os.environ:
                    os.environ[k] = v
    except OSError:
        pass


_load_keys_env()


def _load():
    with open(REG) as f:
        return json.load(f)["models"]


def _runtime():
    try:
        return json.load(open(RUNTIME))
    except Exception:
        return {}


def claude_capped():
    """True when Claude is flagged capped in runtime.json AND its 'until' moment
    hasn't passed. Auto-expires: once claude_capped_until (local wall-clock) is in
    the past, this returns False even if the flag is still set. No date = open-ended.
    Accepts full ISO ('2026-06-20T20:00:00') or date-only ('2026-06-20', treated as
    end-of-day)."""
    rt = _runtime()
    if not rt.get("claude_capped"):
        return False
    until = rt.get("claude_capped_until")
    if until:
        try:
            raw = until.replace("Z", "+00:00")  # accept the canonical UTC 'Z' form
            try:
                deadline = datetime.datetime.fromisoformat(raw)
            except ValueError:
                deadline = datetime.datetime.combine(
                    datetime.date.fromisoformat(until[:10]), datetime.time.max)
            # Compare offset-aware on BOTH sides so a UTC-'Z' stamp never trips the
            # naive-vs-aware TypeError (design failure-mode #4: reader must agree with
            # model.ts). A naive stamp (date-only end-of-day) is treated as local.
            if deadline.tzinfo is None:
                now = datetime.datetime.now()
            else:
                now = datetime.datetime.now(datetime.timezone.utc)
            if now > deadline:
                return False
        except (ValueError, TypeError):
            pass  # unparseable -> treat as open-ended capped
    return True


def manual_hold():
    """True when runtime.json carries capped_manual_hold=true - a DELIBERATE
    `atlas capped on --hold` (t-250 F1). wall_probe's g-104 reconciler reads this
    and REFUSES to auto-clear a held cap (the operator owns its lifetime: budget
    rationing, or a real wall the probe misreads as available). Hold blocks ONLY
    the auto-clear direction; it does not affect route() - a held cap routes
    exactly like any cap via claude_capped(). Fail-safe: absent key or unreadable
    runtime.json ({} from _runtime) -> False, i.e. pre-hold behavior."""
    return bool(_runtime().get("capped_manual_hold"))


def _available(m):
    if m["mode"] in ("local", "online"):
        return True
    return bool(os.environ.get(m.get("auth_env", "")))


def _by_tag(models, tag):
    return [m for m in models if tag in m.get("tags", [])]


def route(intent="reasoning", capped=None, spend_ok=False):
    """Pick a model. intent in {private, reasoning, coding, vision, long-context}.
    capped=None (default) reads the live claude_capped() switch from runtime.json, so
    routing follows reality automatically; pass True/False to force it."""
    if capped is None:
        capped = claude_capped()
    models = _load()
    avail = [m for m in models if _available(m)]

    def first(cands, why):
        cands = [c for c in cands if c in avail]
        return (cands[0], why) if cands else (None, None)

    # 1. private / offline -> local
    if intent in ("private", "offline", "routine"):
        m, _ = first(_by_tag(avail, "private"), "private/offline -> local")
        if m: return m, "private/offline -> local"

    # 2. vision / long-context -> api (kimi/minimax), else free-web gemini
    if intent in ("vision", "long-context"):
        m, w = first(_by_tag(models, intent if intent == "vision" else "long-context"),
                     f"{intent} -> api specialist")
        if m: return m, w
        m, w = first([x for x in models if x["id"] == "gemini-free"], "vision -> free-web gemini")
        if m: return m, w

    # 3. coding + budget -> api deepseek/minimax
    if intent == "coding" and spend_ok:
        m, w = first(_by_tag([x for x in models if x["mode"] == "api"], "coding"),
                     "coding + budget -> api")
        if m: return m, w

    # 4. default quality reasoning -> online subscription, unless capped
    if not capped:
        m, w = first([x for x in models if x["mode"] == "online"], "reasoning -> online (subscription)")
        if m: return m, w

    # 5. capped: zero-budget -> free-web; with budget -> api; else local
    if not spend_ok:
        m, w = first([x for x in models if x["mode"] == "free-web"], "capped + $0 -> free-web")
        if m:
            # Apply per-intent model selection if the model registry has intent_models.
            # Embed the override into a shallow copy so the registry object is never mutated.
            intent_cfg = m.get("intent_models", {}).get(intent)
            if intent_cfg:
                m = dict(m)
                m["_intent_active"] = intent_cfg
            return m, w
    m, w = first([x for x in models if x["mode"] == "api"], "capped + $ -> api")
    if m: return m, w
    m, w = first([x for x in models if x["mode"] == "local"], "fallback -> local")
    return m, w or "no model available"


def call(model, prompt, max_tokens=128, dry_run=False, system=None):
    """Dispatch a prompt to the chosen model. `system` = identity/context (e.g. the
    Atlas CLAUDE.md) injected as a system prompt.
    local  -> Anthropic-format to Ollama (works now)
    online -> guidance (use the Claude Code harness)
    api / free-web -> OpenAI-compatible /chat/completions (works the instant the key is set)
    dry_run=True returns the request it WOULD send (verify without a key/network)."""
    mode = model["mode"]

    if mode == "local":
        body = {"model": model["model"], "max_tokens": max_tokens,
                "messages": [{"role": "user", "content": prompt}]}
        if system:
            body["system"] = system
        req = urllib.request.Request(
            model["endpoint"] + "/v1/messages", data=json.dumps(body).encode(),
            headers={"content-type": "application/json"})
        with urllib.request.urlopen(req, timeout=120) as r:
            data = json.load(r)
        return "".join(b.get("text", b.get("thinking", "")) for b in data.get("content", []))

    if mode == "online":
        return "[online/subscription -> call via the Claude Code harness, not raw HTTP]"

    # api + free-web : OpenAI-compatible
    key = os.environ.get(model.get("auth_env", ""))
    url = model["endpoint"].rstrip("/") + "/chat/completions"
    msgs = ([{"role": "system", "content": system}] if system else []) + \
           [{"role": "user", "content": prompt}]

    # Resolve candidates FIRST so dry_run reflects what would really be sent.
    # free-web: try the runtime-selected model first, then alt_free on 429 (rate-limit
    # resilience). The active OpenRouter model is runtime.json's openrouter_model, so it's
    # switchable with `atlas model <slug>` without editing the registry.
    if mode == "free-web" and model.get("id") == "openrouter-free":
        if "_intent_active" in model:
            cfg = model["_intent_active"]
            candidates = [cfg["primary"]] + cfg.get("alt_free", [])
        else:
            sel = _runtime().get("openrouter_model") or model["model"]
            candidates = [sel] + [m for m in model.get("alt_free", []) if m != sel]
    elif mode == "free-web":
        candidates = [model["model"]] + model.get("alt_free", [])
    else:
        candidates = [model["model"]]

    # t-privacy: OpenRouter defaults to "data_collection": "allow" for any provider
    # that serves a request, which lets free-tier/third-party hosts log or train on
    # prompts. Deny it on the OpenRouter path only (id-gated, not mode-gated, since
    # gemini-free and the api-mode entries hit non-OpenRouter endpoints that don't
    # understand this key). OpenRouter still falls back among remaining compliant
    # providers, so this costs nothing.
    is_openrouter = model.get("id") == "openrouter-free"

    if dry_run:
        dry_body = {"model": candidates[0], "max_tokens": max_tokens, "messages": msgs}
        if is_openrouter:
            dry_body["provider"] = {"data_collection": "deny"}
        return {"POST": url,
                "headers": {"Authorization": "Bearer " + ("***set***" if key else f"<{model.get('auth_env')}>"),
                            "content-type": "application/json"},
                "body": dry_body}
    if not key:
        return f"[needs {model.get('auth_env')} - not set; set it and this POSTs {url}]"

    # t-308 P1: skip candidates still in their backoff cooldown from a recent
    # 429/capacity failure, so we don't re-probe a dead free model every call.
    # If EVERY candidate is cooled down, don't hard-fail the whole request -
    # a cooled-down model still answers most of the time (the cooldown is a
    # courtesy backoff, not a hard circuit-breaker), so fall through to the
    # original full candidate list and try anyway.
    live = [c for c in candidates if not cooldowns.is_cooled_down(c)]
    if live:
        candidates = live

    last = None
    for mname in candidates:
        body = {"model": mname, "max_tokens": max_tokens, "messages": msgs}
        if is_openrouter:
            body["provider"] = {"data_collection": "deny"}
        req = urllib.request.Request(
            url, data=json.dumps(body).encode(),
            headers={"Authorization": f"Bearer {key}", "content-type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                data = json.load(r)
            txt = (data.get("choices") or [{}])[0].get("message", {}).get("content")
            if not txt or not txt.strip():
                # Some reasoning models (e.g. gpt-oss) can spend the whole token
                # budget on a hidden reasoning channel and return empty content.
                # Treat as a failure and fall through to the next candidate rather
                # than returning empty text to the caller.
                last = f"[empty content from {mname}]"
                cooldowns.record_cooldown(mname)
                continue
            cooldowns.clear_cooldown(mname)
            return txt if mname == candidates[0] else f"[via {mname}] {txt}"
        except urllib.error.HTTPError as e:
            body_text = cooldowns.safe_http_error_body(e)
            last = f"[HTTP {e.code} {mname}: {body_text[:100]}]"
            # t-308 P2: fall through to the next candidate on a rate-limit/capacity
            # error, OR when THIS model is simply unavailable (404 / dropped off the
            # free tier / gated behind a data policy we decline / no endpoints).
            # Those are per-model conditions another candidate can satisfy. Only a
            # request/auth-level error (that no other model would fix) hard-fails.
            body_l = body_text.lower()
            model_unavailable = (
                e.code == 404
                or "unavailable for free" in body_l
                or "no endpoints" in body_l
                or "data policy" in body_l
                or "data_collection" in body_l
                or "not a valid model" in body_l
            )
            if cooldowns.is_transient_error(status=e.code, body=body_text) or model_unavailable:
                cooldowns.record_cooldown(mname)
                continue
            return last
        except Exception as e:
            last = f"[error {mname}: {e}]"
            continue
    return last or "[no free model responded]"


if __name__ == "__main__":
    import sys
    intent = sys.argv[1] if len(sys.argv) > 1 else "reasoning"
    capped = "--capped" in sys.argv
    spend = "--spend" in sys.argv
    m, why = route(intent, capped=capped, spend_ok=spend)
    if m:
        print(f"intent={intent} capped={capped} spend_ok={spend}")
        print(f"  -> {m['id']}  ({m['mode']}, {m.get('cost')})   [{why}]")
    else:
        print(f"no model for intent={intent}: {why}")
