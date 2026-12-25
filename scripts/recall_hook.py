#!/usr/bin/env python3
"""
recall_hook.py -- UserPromptSubmit hook: deterministic memory index injection.

Reads a prompt from stdin JSON, resolves the active project from `cwd`, and
injects that project's MEMORY.md index + the home-base MEMORY.md index
verbatim into the Claude Code context via hookSpecificOutput.additionalContext.

History: this hook used to do semantic (Chroma/nomic) recall of individual
memory excerpts. Review on 2026-07-02 found that path injecting near-random
hits (distances 0.35-0.49 against a 0.45 gate -- too close to the junk floor
to be reliable) and the reindex cron leaving 187 orphaned segment dirs. The
vector path is kept in SHADOW MODE below (query + log only, never injected)
so a future data-driven decision can compare it against this deterministic
baseline.

2026-07-04 reindex: swapped the shadow path's embedding model from
nomic-embed-text (atlas_memory collection) to bge-m3 (atlas_memory_v2
collection), full corpus (119 docs), same chunking. Measured on a 15-query
labeled should-hit set: nomic at its 0.45 cutoff admitted avg 16.1/108 docs
per query at 100% hit-recall (14.9% of corpus -- confirms the junk floor).
bge-m3 at an empirically swept 0.48 cutoff admits avg 2.9/119 docs at the
SAME 100% hit-recall (2.4% of corpus) -- ~5.5x fewer false admits. Old
nomic/atlas_memory collection left fully intact (reversible); this only
repoints the shadow-mode query, the live deterministic path below is
untouched.

Invariant: ONLY exits 0. Never exits 2 (which erases the prompt).
"""
import json
import os
_ATLAS_HOME = os.environ.get("ATLAS_HOME") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import signal
import sys
import threading
import time

# ---------------------------------------------------------------------------
# Tunables
# ---------------------------------------------------------------------------
MAX_CHARS = 24000          # ~6000 tokens at a rough 4 chars/token, combined cap
                            # (raised 2026-07-28: 16000 let home (~12.7k) starve
                            # project indexes on every non-home cwd -- see
                            # _build_context's fair-share split below)
SHADOW_K = 15               # shadow-mode: memories to fetch from Chroma
SHADOW_DIST_MAX = 0.480     # shadow-mode: cosine distance ceiling (bge-m3/v2, empirically swept 2026-07-04)

# 2026-07-29 (t-4xx): root-caused the "hook timed out after 15s" bug --
# top_pointers()'s load_corpus() reads every memory .md file across all
# project dirs, several of which live under the cloud-synced CloudDocs mount
# (a cloud-synced directory). When
# macOS has evicted one of those files locally to save space, open().read()
# blocks the underlying kernel read() syscall for as long as it takes
# cloud-synced to materialize it over the network -- measured 72s on one such
# file (see sample() stack: blocked in _Py_read on a CloudDocs path).
# signal.alarm does NOT reliably interrupt this: the blocking read is a
# single kernel syscall, and macOS restarts interrupted reads by default
# (SA_RESTART-like behavior), so the alarm fires but the read resumes
# instead of raising. This has nothing to do with Ollama/chromadb -- that
# path (dense_rank) actually fails FAST (~0s, ConnectionError) when Ollama
# is down, and load_corpus() runs BEFORE bm25_rank/dense_rank regardless of
# whether dense is even attempted, so an Ollama-only guard would not have
# fixed this. The reliable fix is a THREAD-based hard wall-clock bound
# (_call_with_timeout below): run the blocking call on a daemon thread and
# stop waiting on it after the budget, regardless of what it's stuck on.
# A daemon thread that's still blocked in a read() gets torn down by the
# OS the instant the process exits -- it does not stop the hook returning.
INDEX_READ_SECS = 1.5       # deterministic index: hard wall-clock budget per
                            # MEMORY.md read (thread-join). Guards the case the
                            # dataless check cannot see -- a materialized file on
                            # a wedged FileProvider mount, where read() blocks
                            # forever. Fail-open: a timed-out read is treated as
                            # an absent index, same as an evicted one.
SHADOW_ALARM_SECS = 1.0     # shadow-mode: hard wall-clock budget (thread-join)
LIVE_ALARM_SECS = 1.5       # live hybrid-retrieval: hard wall-clock budget (thread-join).
                            # Tight on purpose -- total hook budget is <2s and
                            # rules+triggers+fact_index already cost ~tens of ms.
                            # signal.alarm is kept INSIDE these functions as
                            # defense-in-depth (still useful for CPU-bound
                            # hangs it CAN interrupt), but it is no longer the
                            # primary bound -- the thread-join timeout below is.

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------
_ATLAS_ROOT = _ATLAS_HOME
if _ATLAS_ROOT not in sys.path:
    sys.path.insert(0, _ATLAS_ROOT)

_LOG = os.path.join(_ATLAS_ROOT, "logs", "recall_hook.log")
HOME_LABEL = "home"
RULES_PATH = os.path.expanduser("~/.claude/RULES.md")

# Keyword -> governing-rule trigger map (Phase 1.4). If the prompt mentions
# one of these words, the ONE rule it governs gets echoed inline, right next
# to the moment it's relevant -- targeted repetition beats being buried in a
# 130-line fact index. Keys are checked in order; first match wins per rule
# (a prompt can trigger more than one rule's line).
KEYWORD_RULES = [
    (("push", "pr create", " pr ", "pull request"),
     "RULE: never `git push` / `gh pr create` without an explicit go-ahead this session."),
    (("send", "email", "message", "slack", "chat", "dm "),
     "RULE: no em dash (-) in anything an outside party can see -- use middot or comma."),
    (("apply", "application", "job application"),
     "RULE: never enter passwords/2FA or create accounts on the user's behalf -- surface the auth step."),
    (("commit",),
     "RULE: stage specific paths only (never `git add -A`); no em dash in the commit message if it's outward-visible."),
]


def _call_with_timeout(fn, timeout, *args, **kwargs):
    """Run `fn` on a daemon thread; stop waiting after `timeout` seconds.

    Returns (result, timed_out). On timeout, the thread is ABANDONED (not
    killed -- Python cannot forcibly kill a thread) but this is safe: it's
    a daemon thread, so it never blocks process exit, even mid-syscall.
    This is the primary defense against blocking I/O that signal.alarm
    can't interrupt (e.g. a kernel read() on an unmaterialized cloud-synced
    file) -- see the LIVE_ALARM_SECS/SHADOW_ALARM_SECS comment above."""
    box = {}

    def _run():
        try:
            box["value"] = fn(*args, **kwargs)
        except Exception as e:
            box["error"] = e

    th = threading.Thread(target=_run, daemon=True)
    th.start()
    th.join(timeout)
    if th.is_alive():
        return None, True
    if "error" in box:
        raise box["error"]
    return box.get("value"), False


SF_DATALESS = 0x40000000  # macOS st_flags bit for an cloud-synced-evicted (dataless) file


def _is_dataless(path: str) -> bool:
    """True if `path` is a macOS dataless (cloud-synced-evicted) placeholder --
    reading it would block on a network re-download (measured 72s on one
    such file, see the module docstring above). os.lstat does NOT trigger a
    download, so this check is safe to run unconditionally on the main
    thread. Portable: st_flags is macOS-only; getattr(...,'st_flags',0)
    makes this always False elsewhere (Linux/CI)."""
    try:
        st = os.lstat(path)
    except Exception:
        return False
    return bool(getattr(st, "st_flags", 0) & SF_DATALESS)


def _log(msg: str) -> None:
    """Append a debug line; swallow all errors (never break the hook)."""
    try:
        os.makedirs(os.path.dirname(_LOG), exist_ok=True)
        ts = time.strftime("%Y-%m-%dT%H:%M:%S")
        with open(_LOG, "a", encoding="utf-8") as fh:
            fh.write(f"[{ts}] {msg}\n")
    except Exception:
        pass


def _emit(ctx: str) -> None:
    """Print a well-formed hookSpecificOutput JSON blob and flush.

    Called EXACTLY ONCE per invocation -- Claude Code reads the full stdout
    of the process as a single JSON payload, so a second print would corrupt
    the contract.
    """
    print(json.dumps({
        "hookSpecificOutput": {
            "hookEventName": "UserPromptSubmit",
            "additionalContext": ctx,
        }
    }), flush=True)


# ---------------------------------------------------------------------------
# Deterministic index resolution
# ---------------------------------------------------------------------------
def _read_index(path: str) -> str:
    """Read a MEMORY.md file verbatim; return '' if missing/unreadable.

    Skips (never opens) a dataless/evicted cloud-synced file -- treats it as
    absent rather than blocking the whole hook on a re-download. This is
    the deterministic, fail-open path (always runs, must always return
    fast); degrading to a smaller index beats a 72s hang."""
    if _is_dataless(path):
        _log(f"  [skip] dataless (evicted) {path}")
        return ""

    # 2026-09-01: _is_dataless is necessary but NOT sufficient. When the
    # cloud-synced FileProvider itself wedges (fileproviderd/CloudDocs appex hung
    # rather than the file being evicted), the file is fully materialized --
    # st_flags has no SF_DATALESS bit and blocks are allocated -- yet every
    # read() against the mount returns EINTR or blocks indefinitely. The
    # dataless guard sails straight past that and we hang in open().read(),
    # which is the "hook timed out after 15s" bug all over again in a second
    # flavour. Bound the read on a daemon thread for the same reason the
    # retrieval paths are bounded: signal.alarm cannot interrupt a blocked
    # kernel read, but an abandoned daemon thread costs nothing at exit.
    def _do_read():
        with open(path, encoding="utf-8") as fh:
            return fh.read().strip()

    try:
        text, timed_out = _call_with_timeout(_do_read, INDEX_READ_SECS)
    except Exception:
        return ""
    if timed_out:
        _log(f"  [skip] read timed out after {INDEX_READ_SECS}s (wedged mount?) {path}")
        return ""
    return text or ""


def _project_hash_map():
    """Reverse map: Claude-Code project-dir hash -> (label, memory_dir).

    Derived from scripts/index_memory.py's MEMORY_DIRS (single source of
    truth for which project maps to which memory folder). Excludes "home"
    -- that one is injected unconditionally, not matched against cwd.
    Claude Code project-dir hashes are just the project's absolute path
    with "/" replaced by "-" (verified against ~/.claude/projects/*).
    """
    from scripts.index_memory import MEMORY_DIRS
    out = {}
    for label, memdir in MEMORY_DIRS.items():
        if label == HOME_LABEL:
            continue
        proj_dir = os.path.dirname(memdir)  # .../.claude/projects/<hash>
        h = os.path.basename(proj_dir)
        out[h] = (label, memdir)
    return out


def _active_project(cwd: str, hash_map: dict):
    """Walk cwd up to root, return (label, memory_dir) for the first match."""
    if not cwd:
        return None
    path = os.path.normpath(cwd)
    while True:
        h = path.replace(os.sep, "-")
        if h in hash_map:
            return hash_map[h]
        parent = os.path.dirname(path)
        if parent == path:
            return None
        path = parent


def _count_entries(text: str) -> int:
    """Count top-level memory bullets ("- [...]") in an index block."""
    return sum(1 for line in text.splitlines() if line.lstrip().startswith("- ["))


def _truncate_to_budget(header: str, body: str, budget: int, path_hint: str) -> str:
    """Truncate `body` to fit `budget` chars, cutting on whole lines only, and
    append a LOUD visible marker (never a silent drop) stating how many
    memory entries were hidden and where to find them."""
    full = f"{header}\n{body}"
    if len(full) <= budget:
        return full

    total_entries = _count_entries(body)
    kept_lines = []
    used = len(header) + 1
    for line in body.splitlines():
        # Reserve room for the marker line appended after the loop.
        if used + len(line) + 1 > budget - 120:
            break
        kept_lines.append(line)
        used += len(line) + 1

    kept_text = "\n".join(kept_lines)
    kept_entries = _count_entries(kept_text)
    hidden = max(0, total_entries - kept_entries)
    marker = f"[INDEX TRUNCATED -- {hidden} of {total_entries} memories hidden, see {path_hint}]"
    return f"{header}\n{kept_text}\n{marker}"


def _build_context(cwd: str) -> str:
    from scripts.index_memory import MEMORY_DIRS

    home_dir = MEMORY_DIRS.get(HOME_LABEL, "")
    home_index = _read_index(os.path.join(home_dir, "MEMORY.md")) if home_dir else ""
    home_path = os.path.join(home_dir, "MEMORY.md") if home_dir else ""

    proj_label, proj_index, proj_path = None, "", ""
    try:
        hash_map = _project_hash_map()
        match = _active_project(cwd, hash_map)
        if match:
            proj_label, proj_dir = match
            proj_path = os.path.join(proj_dir, "MEMORY.md")
            proj_index = _read_index(proj_path)
    except Exception as e:
        _log(f"  -> project-resolve EXCEPTION {type(e).__name__}: {e}")

    blocks = []  # (header, body, is_proj, path_hint)
    if proj_label and proj_index:
        blocks.append((f"## Project memory index ({proj_label})", proj_index, True, proj_path))
    if home_index:
        blocks.append(("## Home-base memory index", home_index, False, home_path))

    if not blocks:
        return ""

    full_lens = [len(h) + 1 + len(b) for h, b, _, _ in blocks]
    total = sum(full_lens)
    if total <= MAX_CHARS:
        return "\n\n".join(f"{h}\n{b}" for h, b, _, _ in blocks)

    # Fair-share split: neither index starves the other. Each block gets an
    # equal base share; if a block needs less than its share, the leftover
    # rolls over to whichever block(s) still need more (bug: the old logic
    # gave home-base ALL remaining space unconditionally, which silently
    # dropped ~75% of the atlas-agent-kit project index on every atlas-agent-kit-cwd turn).
    n = len(blocks)
    share = MAX_CHARS // n
    surplus = sum(max(0, share - flen) for flen in full_lens)
    needy = [i for i, flen in enumerate(full_lens) if flen > share]
    extra_each = (surplus // len(needy)) if needy else 0

    rendered = []
    for i, (header, body, is_proj, path_hint) in enumerate(blocks):
        budget = share + extra_each if i in needy else full_lens[i]
        rendered.append(_truncate_to_budget(header, body, budget, path_hint))

    return "\n\n".join(rendered)


def _rules_block() -> str:
    """Loud, distinct hard-rules block -- kept SEPARATE from the fact index
    so it doesn't dilute into 130+ one-liners. Read verbatim; failure to
    read is logged, never silently swallowed into a blank block."""
    text = _read_index(RULES_PATH)
    if not text:
        _log(f"  -> RULES.md missing/unreadable at {RULES_PATH}")
        return ""
    return f"== HARD RULES (enforced) ==\n{text}\n== END HARD RULES =="


def _keyword_reminders(prompt: str) -> str:
    """Targeted repetition: if the prompt mentions push/PR/send/apply/commit
    etc, echo the ONE governing rule inline at the moment of relevance."""
    p = (prompt or "").lower()
    hits = []
    for keywords, rule_line in KEYWORD_RULES:
        if any(kw in p for kw in keywords) and rule_line not in hits:
            hits.append(rule_line)
    if not hits:
        return ""
    return "== TRIGGERED BY THIS PROMPT ==\n" + "\n".join(hits)


# ---------------------------------------------------------------------------
# Phase 2 (t-361) -- hybrid BM25+dense retrieval, LIVE (promoted from shadow)
# ---------------------------------------------------------------------------
class _LiveTimeout(Exception):
    pass


def _live_alarm_handler(signum, frame):  # noqa: ARG001
    raise _LiveTimeout()


def _live_relevant_block(prompt: str) -> str:
    """Best-effort: hybrid (BM25+dense RRF, priority+recency scored) top-3
    pointer block. FAIL-OPEN by construction -- any exception or timeout
    returns "" (nothing injected), never raises past this function. This
    block is ADDITIVE: it augments the deterministic index, never replaces
    it, and the deterministic path runs independently regardless of what
    happens here."""
    if len(prompt) < 8:
        return ""
    old_handler = None
    try:
        old_handler = signal.signal(signal.SIGALRM, _live_alarm_handler)
        signal.alarm(max(1, round(LIVE_ALARM_SECS)))

        from scripts.hybrid_recall import top_pointers, format_pointer_block
        pointers, timed_out = _call_with_timeout(top_pointers, LIVE_ALARM_SECS, prompt)
        if timed_out:
            _log(f"  [live] TIMEOUT after {LIVE_ALARM_SECS}s (thread abandoned) -- "
                 "falling back to deterministic-only")
            return ""
        block = format_pointer_block(pointers)

        signal.alarm(0)
        if pointers:
            _log("  [live] injected=" + ", ".join(f"{p['name']}:{p['score']:.3f}" for p in pointers))
            _log_usage(pointers)
        else:
            _log("  [live] nothing cleared the floor -- injecting nothing")
        return block
    except _LiveTimeout:
        _log(f"  [live] TIMEOUT after {LIVE_ALARM_SECS}s -- falling back to deterministic-only")
        return ""
    except Exception as e:
        _log(f"  [live] EXCEPTION {type(e).__name__}: {e} -- falling back to deterministic-only")
        return ""
    finally:
        try:
            signal.alarm(0)
            if old_handler is not None:
                signal.signal(signal.SIGALRM, old_handler)
        except Exception:
            pass


_USAGE_LOG = os.path.join(_ATLAS_ROOT, "logs", "memory_usage.jsonl")


def _log_usage(pointers) -> None:
    """Append one usage-log line per injected memory (best-effort, never
    raises). index_memory.py can later fold these into a use_count/
    last_used frontmatter field -- see its `fold-usage` command."""
    try:
        os.makedirs(os.path.dirname(_USAGE_LOG), exist_ok=True)
        ts = time.strftime("%Y-%m-%dT%H:%M:%S")
        with open(_USAGE_LOG, "a", encoding="utf-8") as fh:
            for p in pointers:
                fh.write(json.dumps({"ts": ts, "name": p["name"], "project": p["project"]}) + "\n")
    except Exception:
        pass


# ---------------------------------------------------------------------------
# Shadow mode -- old vector path, log-only, never injected (kept for
# side-by-side comparison against the now-live hybrid path above)
# ---------------------------------------------------------------------------
class _ShadowTimeout(Exception):
    pass


def _shadow_alarm_handler(signum, frame):  # noqa: ARG001
    raise _ShadowTimeout()


def _run_shadow(prompt: str) -> None:
    """Best-effort: query Chroma the old way and log what it WOULD have
    injected. Never raises, never affects stdout, never touches _emit."""
    if len(prompt) < 8:
        return
    old_handler = None
    try:
        old_handler = signal.signal(signal.SIGALRM, _shadow_alarm_handler)
        signal.alarm(max(1, round(SHADOW_ALARM_SECS)))

        from facade.atlas_memory import recall_detailed_v2
        hits, timed_out = _call_with_timeout(recall_detailed_v2, SHADOW_ALARM_SECS, prompt, k=SHADOW_K)
        if timed_out:
            _log(f"  [shadow] TIMEOUT after {SHADOW_ALARM_SECS}s (thread abandoned)")
            return

        signal.alarm(0)
        relevant = [h for h in hits if h["distance"] <= SHADOW_DIST_MAX]
        _log("  [shadow] hits=" + ", ".join(f"{h['name']}:{h['distance']:.2f}" for h in hits))
        _log(f"  [shadow] would-inject={len(relevant)} (<= {SHADOW_DIST_MAX})")
    except _ShadowTimeout:
        _log(f"  [shadow] TIMEOUT after {SHADOW_ALARM_SECS}s")
    except Exception as e:
        _log(f"  [shadow] EXCEPTION {type(e).__name__}: {e}")
    finally:
        try:
            signal.alarm(0)
            if old_handler is not None:
                signal.signal(signal.SIGALRM, old_handler)
        except Exception:
            pass


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
try:
    raw_input = sys.stdin.read()
    data = json.loads(raw_input)
    prompt = data.get("prompt", "")
    cwd = data.get("cwd", "")
    _log(f"FIRED prompt={prompt[:90]!r} cwd={cwd!r}")

    rules = _rules_block()
    triggers = _keyword_reminders(prompt)
    fact_index = _build_context(cwd)

    # Phase 2 (t-361): hybrid top-3 pointer block, additive, below the
    # deterministic index. Wrapped internally with its own timeout/except --
    # if it fails for any reason it returns "" and everything above still
    # injects untouched (fail-open).
    live_block = _live_relevant_block(prompt)

    parts = [p for p in (rules, triggers, fact_index, live_block) if p]
    ctx = "\n\n".join(parts)
    _log(f"  -> INJECTED {len(ctx)} chars (rules={len(rules)}, triggers={len(triggers)}, "
         f"index={len(fact_index)}, live={len(live_block)})")

    # Shadow mode: old dense-only path, kept log-only for side-by-side
    # comparison against the now-live hybrid path. Never allowed to affect
    # the emitted context or the exit path.
    _run_shadow(prompt)

    _emit(ctx)
    sys.exit(0)

except Exception as e:
    _log(f"  -> EXCEPTION {type(e).__name__}: {e}")
    _emit("")
    sys.exit(0)
