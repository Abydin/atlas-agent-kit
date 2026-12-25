#!/usr/bin/env python3
"""
hybrid_recall.py -- Phase 2 of the memory-recall overhaul (t-361).

Adds PRECISION semantic retrieval on top of the Phase 0/1 deterministic
MEMORY.md index injection. This module is a pure retrieval library --
recall_hook.py calls `top_pointers()` and decides what (if anything) to
inject; this file has no knowledge of the hook's stdout contract.

Design (Fable, t-361 Phase 2):
  1. Hybrid retriever: BM25 (rank_bm25, pure-Python, in-process) lexical
     search fused with the existing bge-m3 dense vectors (atlas_memory_v2
     Chroma collection) via Reciprocal Rank Fusion (RRF). RRF is RANK-based,
     not distance-based -- this sidesteps the absolute-distance-threshold
     fragility that made the v1/shadow dense-only path admit near-random
     hits at its 0.48 ceiling (measured: 15/15 admitted at the ceiling on
     the labeled eval set, i.e. the cutoff wasn't actually discriminating).
     Keyword-shaped queries ("client-a ssh", "em dash", "ashby form") win on
     BM25; paraphrases win on dense. Fusing beats either alone.
  2. Generative-Agents-style scoring: final_score = rrf_relevance x
     recency_decay x priority_weight. Recency comes from file mtime
     (exponential decay, gentle floor so old-but-correct rules don't vanish
     just because they haven't been edited recently). Priority comes from
     a `priority:` frontmatter field: hard-rule > high > normal (default).
  3. Conservative floor: if the best fused score doesn't clear MIN_SCORE,
     return nothing. Silent-nothing beats injected noise (same philosophy
     as the old distance gate, just rank-based now).
  4. Wikilink 1-hop expansion: each top hit's body is scanned for
     [[wikilinks]]; a linked neighbor tagged priority hard-rule/high that
     isn't already in the result set gets pulled in too (capped).

Frontmatter conventions this module reads:
  priority: hard-rule | high | normal (default normal if absent)
  superseded-by: <memory-name>  -- marks a memory as superseded by a newer
      one. Not migrated repo-wide (Phase 2 scope is additive, not a
      cleanup pass) -- documented here so future curation (Mnemosyne) can
      adopt it. A memory carrying this field is excluded from retrieval
      results (its replacement should surface instead).

Everything in this module is designed to run inside a tight external
timeout (see recall_hook.py's _live_relevant_block) and must never raise
past its own boundary -- callers wrap it, but functions here also degrade
internally (e.g. dense search failing just leaves BM25-only fusion).
"""
import glob
import math
import os
_ATLAS_HOME = os.environ.get("ATLAS_HOME") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import re
import socket
import time

_ATLAS_ROOT = _ATLAS_HOME

SF_DATALESS = 0x40000000  # macOS st_flags bit for an cloud-synced-evicted (dataless) file


def _is_dataless(path):
    """True if `path` is a macOS dataless (cloud-synced-evicted) placeholder --
    reading it would block on a network re-download. os.lstat does NOT
    trigger a download, so this check is safe. Portable: always False on
    non-macOS (st_flags absent)."""
    try:
        st = os.lstat(path)
    except Exception:
        return False
    return bool(getattr(st, "st_flags", 0) & SF_DATALESS)


_LOG = os.path.join(_ATLAS_ROOT, "logs", "recall_hook.log")


def _log(msg):
    """Best-effort append to the shared recall_hook log; never raises."""
    try:
        os.makedirs(os.path.dirname(_LOG), exist_ok=True)
        ts = time.strftime("%Y-%m-%dT%H:%M:%S")
        with open(_LOG, "a", encoding="utf-8") as fh:
            fh.write(f"[{ts}] {msg}\n")
    except Exception:
        pass

_OLLAMA_HOST = "127.0.0.1"
_OLLAMA_PORT = 11434
_OLLAMA_PROBE_TIMEOUT = 0.2  # seconds -- cheap TCP connect, not a full request


def _ollama_reachable():
    """Fast (~0.2s worst case) reachability probe. Ollama is intentionally
    kept DOWN on local-host (killed to stop 16GB jetsam crashes -- see
    reference-local-host-memory-pressure-crashes) so dense retrieval fails
    constantly; this lets dense_rank short-circuit instead of paying the
    connection cost on every call. Best-effort: any error means "treat as
    unreachable" (dense_rank already degrades gracefully on failure)."""
    try:
        with socket.create_connection((_OLLAMA_HOST, _OLLAMA_PORT), timeout=_OLLAMA_PROBE_TIMEOUT):
            return True
    except OSError:
        return False

# ---------------------------------------------------------------------------
# Tunables
# ---------------------------------------------------------------------------
RRF_K = 60              # standard RRF smoothing constant
BM25_TOPN = 15          # candidates pulled from each retriever before fusion
DENSE_TOPN = 15
RECENCY_HALFLIFE_DAYS = 365.0  # memories here are durable rules/lessons, not
                                # perishable news -- most of the corpus is
                                # weeks-to-months old and still fully valid.
                                # A 90-day halflife was measured to decay a
                                # 69-day-old, dual-retriever-agreed TRUE
                                # positive (feedback-resume-no-em-dashes)
                                # below MIN_SCORE -- recency should be a
                                # gentle tiebreak, not a validity clock.
RECENCY_FLOOR = 0.6     # oldest memories still keep at least this multiplier
PRIORITY_WEIGHT = {"hard-rule": 1.20, "high": 1.10, "normal": 1.0}
                        # Gentle tiebreak, not a ranking override. Measured
                        # bug at 2.0/1.5: a tangentially-related high-priority
                        # doc (feedback-commit-inflight-work) outscored and
                        # displaced the actually-correct match
                        # (feedback-cockpit-hq-ux) for a "atlas-agent-kit cockpit UX"
                        # query -- priority must nudge among near-ties, not
                        # override real relevance signal.
MIN_SCORE = 0.025       # conservative floor, calibrated against the eval set
                        # (see scripts/eval_recall.py). Empirically: real hits on
                        # the labeled set score 0.03-0.09; off-topic control
                        # queries ("what should I eat for lunch", a random
                        # nonsense string) top out at 0.015-0.022 even after
                        # priority-weight inflation -- 0.025 sits in the gap.

# NOTE (t-361 Phase 2 follow-up, tried and REVERTED): a single-retriever
# strong-BM25-match bypass was tried here to let a doc found only by BM25
# (no dense agreement) past the MIN_SCORE floor when its raw score was very
# high. It measurably fixed one false negative ("never git add -A") but
# cost 7.4pp of precision@3 (46.3%->38.9%) for only 3.7pp of recall@3
# (70.4%->74.1%), by also admitting a topically-adjacent-but-off-label
# sibling rule into OTHER queries' top-3 (this corpus is a tight cluster of
# related git/push/verify/outward-send rules that share vocabulary). Reverted
# 2026-07-28: lower precision means more dilution in the injected context,
# which is the exact failure mode this overhaul exists to fix, and the
# recall it bought was for a hard-rule memory that's ALREADY always-injected
# verbatim via the RULES.md block (Phase 1) -- redundant recall at a real
# precision cost. If this is revisited, keep the two-tier raw-score design
# (unconditional STRONG tier + priority-gated MODERATE tier) and calibrate
# tight; don't widen MODERATE, that's what caused the collateral dilution.
TOP_K = 3               # pointers injected
WIKILINK_MAX_EXTRA = 2  # cap on wikilink-expansion additions


def _read_frontmatter(text):
    """Parse a memory file's frontmatter into a flat dict (top-level keys
    only -- nested `metadata:` blocks are ignored here, that's a separate
    concern from index_memory.py's mtype parsing)."""
    fm = {}
    m = re.match(r"^---\s*\n(.*?)\n---\s*\n(.*)$", text, re.S)
    if not m:
        return fm, text
    for line in m.group(1).splitlines():
        s = line.strip()
        if ":" in s and not s.startswith(" ") and not line.startswith((" ", "\t")):
            k, _, v = s.partition(":")
            fm[k.strip()] = v.strip().strip('"')
    return fm, m.group(2)


def load_corpus():
    """Scan every MEMORY_DIRS project dir; return a list of doc dicts:
    {key, project, name, description, priority, superseded_by, path,
     mtime, body, tokens_text}. `key` = "{project}::{name}" (matches the
     Chroma doc id convention in index_memory.py)."""
    from scripts.index_memory import MEMORY_DIRS

    docs = []
    skipped_dataless = 0
    for project, directory in MEMORY_DIRS.items():
        if not os.path.isdir(directory):
            continue
        for fpath in sorted(glob.glob(os.path.join(directory, "**", "*.md"), recursive=True)):
            base = os.path.basename(fpath)
            if base == "MEMORY.md":
                continue
            if os.sep + "_archive" + os.sep in fpath:
                continue
            if os.sep + ".snapshots" + os.sep in fpath:
                continue
            if _is_dataless(fpath):
                # Evicted cloud-synced placeholder -- reading it would block on a
                # network re-download (measured 72s). Skip it: a smaller
                # corpus beats a hung hook. Counted below so callers can log.
                skipped_dataless += 1
                continue
            try:
                text = open(fpath, encoding="utf-8").read()
            except Exception:
                continue
            name = os.path.splitext(base)[0]
            fm, body = _read_frontmatter(text)
            name = fm.get("name", name)
            description = fm.get("description", "")
            priority = fm.get("priority", "normal")
            if priority not in PRIORITY_WEIGHT:
                priority = "normal"
            superseded_by = fm.get("superseded-by", "")
            try:
                mtime = os.path.getmtime(fpath)
            except Exception:
                mtime = time.time()
            docs.append({
                "key": f"{project}::{name}",
                "project": project,
                "name": name,
                "description": description,
                "priority": priority,
                "superseded_by": superseded_by,
                "path": fpath,
                "mtime": mtime,
                "body": body.strip(),
                "tokens_text": f"{name} {description} {body}",
            })
    if skipped_dataless:
        _log(f"  [hybrid] load_corpus: skipped {skipped_dataless} dataless (evicted) files")
    return docs


_TOKEN_RE = re.compile(r"[a-z0-9]+")

# Small stopword list. Necessary because this corpus is tiny (~200 docs) --
# BM25's IDF assumes common words are common IN THE CORPUS, but a 200-doc
# corpus doesn't give words like "what"/"should"/"before" enough volume to
# be correctly downweighted, so they were driving false-positive matches on
# fully off-topic queries ("what should I eat for lunch" scoring an 8.8 raw
# BM25 hit against an unrelated memory purely off "should"/"before"/"for"
# overlap -- see scripts/eval_recall.py negative controls).
_STOPWORDS = frozenset("""
a an the this that these those is are was were be been being
i you he she it we they me him her us them my your his its our their
what which who whom whose when where why how
do does did doing done
have has had having
will would shall should can could may might must
not no nor
in on at by for with about against between into through during
before after above below to from up down out off over under
again further then once here there all any both each few more most
other some such only own same so than too very just
and or but if
of as
""".split())


def _tokenize(text):
    return [t for t in _TOKEN_RE.findall(text.lower()) if t not in _STOPWORDS]


def build_bm25(docs):
    """Return (BM25Okapi instance, doc_keys_in_bm25_order), or (None, []) if
    `docs` is empty. BM25Okapi's constructor divides by corpus_size --
    raises ZeroDivisionError on an empty corpus. This is now a real
    possibility (not just a theoretical edge case): under real disk
    pressure, load_corpus() skipping dataless files can leave a near-empty
    or empty corpus, and this whole module's contract is "never raise past
    its own boundary" (see module docstring) -- an unguarded crash here
    would defeat that."""
    if not docs:
        return None, []
    from rank_bm25 import BM25Okapi
    corpus_tokens = [_tokenize(d["tokens_text"]) for d in docs]
    bm25 = BM25Okapi(corpus_tokens)
    return bm25, [d["key"] for d in docs]


def bm25_rank(query, docs, bm25, keys, topn=BM25_TOPN):
    """Return ranked list of doc keys (best first)."""
    if bm25 is None or not keys:
        return []
    scores = bm25.get_scores(_tokenize(query))
    order = sorted(range(len(scores)), key=lambda i: -scores[i])
    return [keys[i] for i in order[:topn] if scores[i] > 0]


DENSE_DIST_MAX = 0.480  # reuse the empirically-swept bge-m3 gate (index_memory.py
                         # V2_DIST_THRESHOLD) -- dense search always returns its
                         # top-K regardless of true relevance, so admission must be
                         # gated on absolute distance, not just rank. RRF still does
                         # the rank fusion; this only decides who's ELIGIBLE for it.


def dense_rank(query, topn=DENSE_TOPN, dist_max=DENSE_DIST_MAX):
    """Return ranked list of doc keys (best first) from the bge-m3 Chroma
    collection, admitting only hits within dist_max. Raises on any Chroma
    failure -- caller decides whether to degrade to BM25-only."""
    from facade.atlas_memory import recall_detailed_v2
    hits = recall_detailed_v2(query, k=topn)
    return [f"{h['project']}::{h['name']}" for h in hits if h["distance"] <= dist_max]


def rrf_fuse(*ranked_lists, k=RRF_K):
    """Reciprocal Rank Fusion over any number of ranked key-lists.
    Returns {key: fused_score}, higher is better."""
    scores = {}
    for ranked in ranked_lists:
        for rank, key in enumerate(ranked, start=1):
            scores[key] = scores.get(key, 0.0) + 1.0 / (k + rank)
    return scores


def recency_decay(mtime, now=None):
    now = now or time.time()
    age_days = max(0.0, (now - mtime) / 86400.0)
    decay = 0.5 ** (age_days / RECENCY_HALFLIFE_DAYS)
    return max(RECENCY_FLOOR, decay)


def score_docs(query, docs, bm25=None, keys=None, use_dense=True, now=None):
    """Core hybrid scoring. Returns a list of (doc, final_score) sorted
    descending, excluding superseded docs. Never raises: dense failure
    just drops to BM25-only fusion.

    Admission vs. ranking are deliberately split: `admission_score` (rrf x
    recency, NO priority) is what MIN_SCORE gates on -- priority must never
    be able to conjure a floor-clearing score out of a weak/spurious match.
    `final_score` (admission_score x priority_weight) is priority-boosted
    and used ONLY to re-rank among candidates that already cleared the
    floor on their own merit. Measured bug this fixes: at priority_weight
    applied pre-gate, a hard-rule doc's single incidental low-rank BM25
    overlap with an OFF-TOPIC query (e.g. "what should I eat for lunch"
    weakly matching a completely unrelated hard-rule memory) inflated past
    MIN_SCORE and fired as a false positive -- see scripts/eval_recall.py's
    negative controls."""
    if bm25 is None or keys is None:
        bm25, keys = build_bm25(docs)

    bm25_hits = bm25_rank(query, docs, bm25, keys)
    dense_hits = []
    if use_dense and _ollama_reachable():
        try:
            dense_hits = dense_rank(query)
        except Exception:
            dense_hits = []

    fused = rrf_fuse(bm25_hits, dense_hits)
    by_key = {d["key"]: d for d in docs}

    scored = []
    for key, rrf_score in fused.items():
        doc = by_key.get(key)
        if doc is None or doc.get("superseded_by"):
            continue
        decay = recency_decay(doc["mtime"], now=now)
        admission_score = rrf_score * decay
        if admission_score < MIN_SCORE:
            continue
        weight = PRIORITY_WEIGHT.get(doc["priority"], 1.0)
        final = admission_score * weight
        scored.append((doc, final))

    scored.sort(key=lambda t: -t[1])
    return scored


def _wikilinks(body):
    return set(re.findall(r"\[\[([^\]]+)\]\]", body))


def top_pointers(query, docs=None, bm25=None, keys=None, top_k=TOP_K,
                  min_score=MIN_SCORE, now=None):
    """Return the final pointer list for injection: up to `top_k` hybrid
    hits plus up to WIKILINK_MAX_EXTRA high-priority 1-hop wikilink
    neighbors. Each item: {name, project, path, priority, description,
    body, why, score}. Returns [] if nothing clears min_score (conservative
    floor -- silent beats noisy)."""
    if docs is None:
        docs = load_corpus()
    scored = score_docs(query, docs, bm25=bm25, keys=keys, now=now)
    if not scored or scored[0][1] < min_score:
        return []

    top = scored[:top_k]
    by_name = {d["name"]: d for d, _ in scored}
    result = []
    seen_names = set()
    for doc, score in top:
        result.append({**doc, "why": "hybrid retrieval (BM25+dense, RRF)", "score": score})
        seen_names.add(doc["name"])

    # Wikilink 1-hop expansion: pull in high-priority neighbors linked from
    # the top hits that aren't already surfaced.
    extra = 0
    for doc, _score in top:
        if extra >= WIKILINK_MAX_EXTRA:
            break
        for link in _wikilinks(doc["body"]):
            if extra >= WIKILINK_MAX_EXTRA:
                break
            neighbor = by_name.get(link)
            if not neighbor or neighbor["name"] in seen_names:
                continue
            if neighbor["priority"] not in ("hard-rule", "high"):
                continue
            result.append({**neighbor, "why": f"wikilink from {doc['name']}", "score": 0.0})
            seen_names.add(neighbor["name"])
            extra += 1

    return result


def format_pointer_block(pointers):
    """Render the injection block per Fable's spec: pointers for normal-
    priority hits, full body for hard-rule/high hits."""
    if not pointers:
        return ""
    lines = ["== LIKELY-RELEVANT MEMORIES (Read before acting) =="]
    for p in pointers:
        if p["priority"] in ("hard-rule", "high"):
            lines.append(f"{p['name']} -- {p['path']} -- {p['why']}")
            lines.append(f"  BODY: {p['body']}")
        else:
            one_liner = p["description"] or p["body"].splitlines()[0][:160]
            lines.append(f"{p['name']} -- {p['path']} -- {one_liner}")
    return "\n".join(lines)


if __name__ == "__main__":
    import sys
    q = " ".join(sys.argv[1:]) or "test query"
    ptrs = top_pointers(q)
    print(format_pointer_block(ptrs) or "(nothing cleared the floor)")
