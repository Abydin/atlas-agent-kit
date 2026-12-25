#!/usr/bin/env python3
"""
Atlas memory FACADE - the model-independent interface to Atlas's memory.
Four verbs the brain calls; backends swappable behind them (future-proofing).

    remember(name, description, body, mtype)   # write a curated memory (markdown canon)
    recall(query, k)                           # semantic recall (Chroma) -> keyword fallback
    relate(name)                               # wikilink-graph neighbors  [[links]]
    forget(name)                               # archive a memory out of canon

Design: markdown across MEMORY_DIRS is the CANON (source of truth). recall() uses the
Chroma index if available (full-corpus, all projects), else degrades gracefully to
keyword search across all dirs (so it works with stdlib only).
relate()/remember()/forget() operate on the home-base MEMORY_DIR.

Interpreter for semantic mode: $ATLAS_HOME/.venv-memory/bin/python (Python 3.11 + chromadb)
STATUS: fully functional - semantic mode when venv + index built; keyword fallback otherwise.
"""
import os, re, glob, datetime, sys
_ATLAS_HOME = os.environ.get("ATLAS_HOME") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

sys.path.insert(0, os.path.join(_ATLAS_HOME, "scripts"))
import memory_config  # noqa: E402

# Full corpus for keyword fallback (same folder set as index_memory.py).
_ALL_MEMORY_DIRS = {k: os.path.expanduser(v) for k, v in memory_config.memory_folders().items()}

# Home-base is the write target for remember() / forget()
MEMORY_DIR = os.path.expanduser(os.environ.get(
    "ATLAS_MEMORY_DIR", _ALL_MEMORY_DIRS.get("home", os.path.join(_ATLAS_HOME, "memory", "home"))))
ARCHIVE_DIR = os.path.join(MEMORY_DIR, "_archive")

CHROMA_DIR = os.path.join(_ATLAS_HOME, "memory", "chroma")
COLLECTION = "atlas_memory"

# Embedding model: nomic-embed-text via local ollama.
# MUST match what index_memory.py uses at index time - same EF = same vector space.
_OLLAMA_URL = "http://localhost:11434/api/embeddings"
_EMBED_MODEL = "nomic-embed-text"


def _nomic_ef():
    """Return OllamaEmbeddingFunction for nomic-embed-text."""
    from chromadb.utils.embedding_functions import OllamaEmbeddingFunction
    return OllamaEmbeddingFunction(url=_OLLAMA_URL, model_name=_EMBED_MODEL)


def _get_collection(client):
    """Get the atlas_memory collection with the nomic embedding function attached.

    hnsw:space=cosine is passed so a FRESHLY CREATED collection gets the right metric.
    If the collection already exists, chromadb ignores the metadata arg - the metric
    was locked at creation by index_memory.py which sets cosine there too.
    """
    return client.get_or_create_collection(
        COLLECTION,
        embedding_function=_nomic_ef(),
        metadata={"hnsw:space": "cosine"},
    )


def _files():
    """All indexable .md files across every project (keyword fallback + relate)."""
    result = []
    for project, directory in _ALL_MEMORY_DIRS.items():
        if not os.path.isdir(directory):
            continue
        for f in sorted(glob.glob(os.path.join(directory, "**", "*.md"), recursive=True)):
            base = os.path.basename(f)
            if base == "MEMORY.md":
                continue
            if os.sep + "_archive" + os.sep in f:
                continue
            # t-341: pre-UPDATE snapshots (apply_distill.py's
            # _snapshot_before_update) are backup copies, not memories.
            if os.sep + ".snapshots" + os.sep in f:
                continue
            result.append((project, f))
    return result


def _parse(path):
    text = open(path, encoding="utf-8").read()
    name = os.path.splitext(os.path.basename(path))[0]
    desc, mtype, body = "", "reference", text
    m = re.match(r"^---\s*\n(.*?)\n---\s*\n(.*)$", text, re.S)
    if m:
        fm, body = m.group(1), m.group(2)
        for line in fm.splitlines():
            s = line.strip()
            if s.startswith("name:"): name = s.split(":", 1)[1].strip()
            elif s.startswith("description:"): desc = s.split(":", 1)[1].strip()
            elif s.startswith("type:"): mtype = s.split(":", 1)[1].strip()
    return {"name": name, "description": desc, "type": mtype,
            "body": body.strip(), "path": path}


# --- remember -------------------------------------------------------------
def remember(name, description, body, mtype="reference"):
    """Write a curated memory file to home-base canon. Returns the path."""
    path = os.path.join(MEMORY_DIR, f"{name}.md")
    content = (f"---\nname: {name}\ndescription: {description}\n"
               f"metadata:\n  type: {mtype}\n---\n\n{body}\n")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(content)
    # Upsert into Chroma index so recall() sees it without waiting for the cron.
    # Use the same EF + search_document prefix as index_memory.py.
    try:
        import chromadb
        client = chromadb.PersistentClient(path=CHROMA_DIR)
        col = _get_collection(client)
        doc_id = f"home::{name}"
        col.upsert(ids=[doc_id],
                   documents=[f"search_document: [home] {name}\n{description}\n\n{body}"],
                   metadatas=[{"name": name, "type": mtype, "description": description,
                                "path": path, "project": "home"}])
    except Exception:
        pass  # index stale until next cron run; markdown canon is still written
    return path


# --- recall ---------------------------------------------------------------
def recall(query, k=5):
    """Semantic recall via Chroma (full corpus) if available; else keyword fallback."""
    try:
        import chromadb
        client = chromadb.PersistentClient(path=CHROMA_DIR)
        col = _get_collection(client)
        # Verify index is non-empty before querying
        if col.count() == 0:
            raise RuntimeError("empty index")
        # nomic task prefix for retrieval queries
        res = col.query(query_texts=[f"search_query: {query}"], n_results=k)
        return [{"name": m["name"], "description": m["description"],
                 "type": m["type"], "project": m.get("project", "?"),
                 "score": 1 - d, "mode": "semantic"}
                for m, d in zip(res["metadatas"][0], res["distances"][0])]
    except Exception:
        # Graceful degradation: keyword overlap across all project dirs
        terms = [t for t in re.findall(r"\w+", query.lower()) if len(t) > 2]
        scored = []
        for project, f in _files():
            mem = _parse(f)
            hay = f"{mem['name']} {mem['description']} {mem['body']}".lower()
            score = sum(hay.count(t) for t in terms)
            if score:
                scored.append({"name": mem["name"], "description": mem["description"],
                               "type": mem["type"], "project": project,
                               "score": score, "mode": "keyword"})
        return sorted(scored, key=lambda x: -x["score"])[:k]


# --- recall_detailed ------------------------------------------------------
def recall_detailed(query, k=5):
    """Semantic-only recall via Chroma; returns raw distances + path.

    Returns list of {name, description, project, path, distance}.
    Raises on any Chroma failure (empty index, import error, query error).
    No keyword fallback - callers gate on distance, keyword has none.
    """
    import chromadb
    client = chromadb.PersistentClient(path=CHROMA_DIR)
    col = _get_collection(client)
    if col.count() == 0:
        raise RuntimeError("empty Chroma index")
    # nomic task prefix for retrieval queries
    res = col.query(query_texts=[f"search_query: {query}"], n_results=k)
    return [
        {
            "name": m["name"],
            "description": m.get("description", ""),
            "project": m.get("project", "?"),
            "path": m["path"],
            "distance": d,
        }
        for m, d in zip(res["metadatas"][0], res["distances"][0])
    ]


# --- recall_detailed_v2 (2026-07-04 bge-m3 reindex, precision fix) --------
# v1 (recall_detailed above, nomic-embed-text/atlas_memory) is left fully
# intact and reachable -- this is a reversible addition, not a replacement.
# Measured evidence: at nomic's live 0.45 cutoff, avg 16.1/108 docs admitted
# per query at 100% hit-recall (14.9% of corpus -- flat junk floor). At
# bge-m3's empirically swept 0.48 cutoff, avg 2.9/119 docs admitted at the
# SAME 100% hit-recall (2.4% of corpus) -- ~5.5x fewer false admits.
COLLECTION_V2 = "atlas_memory_v2"
_EMBED_MODEL_V2 = "bge-m3"
V2_DIST_THRESHOLD = 0.48  # empirically chosen -- see scripts/index_memory.py


def _bge_ef():
    from chromadb.utils.embedding_functions import OllamaEmbeddingFunction
    return OllamaEmbeddingFunction(url=_OLLAMA_URL, model_name=_EMBED_MODEL_V2)


def _get_collection_v2(client):
    return client.get_or_create_collection(
        COLLECTION_V2,
        embedding_function=_bge_ef(),
        metadata={"hnsw:space": "cosine"},
    )


def recall_detailed_v2(query, k=5):
    """Semantic-only recall via the bge-m3 atlas_memory_v2 collection.

    Same contract as recall_detailed(): raises on any Chroma failure (empty
    index, import error, query error), no keyword fallback. bge-m3 has no
    nomic-style search_query:/search_document: task-prefix convention, so
    the query is embedded plain (must match how index-v2 embedded docs).
    """
    import chromadb
    client = chromadb.PersistentClient(path=CHROMA_DIR)
    col = _get_collection_v2(client)
    if col.count() == 0:
        raise RuntimeError("empty atlas_memory_v2 index")
    res = col.query(query_texts=[query], n_results=k)
    return [
        {
            "name": m["name"],
            "description": m.get("description", ""),
            "project": m.get("project", "?"),
            "path": m["path"],
            "distance": d,
        }
        for m, d in zip(res["metadatas"][0], res["distances"][0])
    ]


# --- relate ---------------------------------------------------------------
def relate(name):
    """Wikilink-graph neighbors: who this memory links to, and who links to it."""
    links_out, links_in = set(), set()
    target = name
    for _proj, f in _files():
        mem = _parse(f)
        outs = set(re.findall(r"\[\[([^\]]+)\]\]", mem["body"]))
        if mem["name"] == target:
            links_out = outs
        if target in outs:
            links_in.add(mem["name"])
    return {"name": target, "links_to": sorted(links_out),
            "linked_from": sorted(links_in)}


# --- forget ---------------------------------------------------------------
def forget(name):
    """Archive a memory out of the home-base canon (reversible; not a hard delete)."""
    src = os.path.join(MEMORY_DIR, f"{name}.md")
    if not os.path.exists(src):
        return None
    os.makedirs(ARCHIVE_DIR, exist_ok=True)
    stamp = datetime.datetime.now().strftime("%Y%m%d")
    dst = os.path.join(ARCHIVE_DIR, f"{name}.{stamp}.md")
    os.rename(src, dst)
    return dst


if __name__ == "__main__":
    import sys
    if len(sys.argv) >= 3 and sys.argv[1] == "recall":
        for r in recall(" ".join(sys.argv[2:])):
            proj = r.get("project", "?")
            print(f"  [{r['mode']}][{proj}] {r['name']} ({r['type']}) "
                  f"score={r['score']:.3f} - {r['description']}")
    elif len(sys.argv) >= 3 and sys.argv[1] == "relate":
        print(relate(sys.argv[2]))
    else:
        print("usage: atlas_memory.py recall <query> | relate <name>")
