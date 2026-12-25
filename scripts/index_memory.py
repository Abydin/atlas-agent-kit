#!/usr/bin/env python3
"""
Atlas memory indexer - full-corpus, multi-project edition
==========================================================
Embeds ALL Atlas markdown memory (across every project) into a single local
Chroma vector store for SEMANTIC recall. Markdown is the source of truth;
the index is derived and fully rebuildable.

Embedding model: nomic-embed-text (768-dim) via local ollama server.
Task prefixes (critical for nomic ranking quality):
  - documents: "search_document: <text>"
  - queries:   "search_query: <text>"
Both sides MUST use the same OllamaEmbeddingFunction instance shape.

Usage:
  python index_memory.py index          # delete+recreate collection, index ALL dirs
  python index_memory.py query "<q>"    # semantic recall test (top 5)
  python index_memory.py query "<q>" 8  # semantic recall test (top N)

v2 (2026-07-04 reindex, bge-m3, precision fix -- see COLLECTION_V2 below):
  python index_memory.py index-v2       # rebuild atlas_memory_v2 (bge-m3), leaves v1 intact
  python index_memory.py query-v2 "<q>" # query the bge-m3 collection

Interpreter: $ATLAS_HOME/.venv-memory (Python 3.11, chromadb installed)
  $ATLAS_HOME/.venv-memory/bin/python index_memory.py index

Config:
  ATLAS_MEMORY_DIR   override home-base dir only (legacy; prefer MEMORY_DIRS below)
  CHROMA_DIR         override chroma store path (default $ATLAS_HOME/memory/chroma)

Index policy:
  - Stable doc ID = "{project}::{name}" - upsert is idempotent, safe to re-run
  - Each doc carries metadata: name, type, description, path, project
  - MEMORY.md excluded (index, not content)
  - _archive/ subdir excluded (archived = out of canon)
  - If a project dir doesn't exist, it's skipped with a warning (not a fatal error)
  - IMPORTANT: cmd_index() deletes the old collection first to clear the 384-dim
    all-MiniLM embeddings and start fresh with 768-dim nomic embeddings.
"""
import os, sys, glob, re
_ATLAS_HOME = os.environ.get("ATLAS_HOME") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# ---------------------------------------------------------------------------
# Corpus map: label -> directory path
# Extend here when new project memory folders are created.
# ---------------------------------------------------------------------------
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import memory_config  # noqa: E402

MEMORY_DIRS = {k: os.path.expanduser(v) for k, v in memory_config.memory_folders().items()}

# Legacy env override: still honoured for the home-base dir
_env_home = os.environ.get("ATLAS_MEMORY_DIR")
if _env_home:
    MEMORY_DIRS["home"] = os.path.expanduser(_env_home)

CHROMA_DIR = os.path.expanduser(
    os.environ.get("CHROMA_DIR", os.path.join(_ATLAS_HOME, "memory", "chroma")))
COLLECTION = "atlas_memory"

# ---------------------------------------------------------------------------
# v2: bge-m3 reindex (2026-07-04, t-168/g-100 recall-precision fix)
# ---------------------------------------------------------------------------
# Measured against a 15-query labeled should-hit set over the full ~108-119
# doc corpus: nomic-embed-text at its live 0.45 shadow cutoff admits an avg
# of 16.1/108 docs per query (14.9% of corpus) at 100% hit-recall -- a flat
# junk floor. bge-m3 at an empirically swept 0.48 cutoff admits avg 2.9/119
# docs per query (2.4% of corpus) at the SAME 100% hit-recall -- ~5.5x fewer
# false admits. bge-m3 has no nomic-style search_document:/search_query: task
# prefix (that convention is nomic-specific and would just be noise tokens
# here), so v2 documents/queries are embedded plain.
#
# Kept in a SEPARATE collection so the v1 (nomic/atlas_memory) collection
# stays intact and rebuildable -- this reindex is reversible.
COLLECTION_V2 = "atlas_memory_v2"
EMBED_MODEL_V2 = "bge-m3"
V2_DIST_THRESHOLD = 0.48  # empirically chosen -- see comment above


def _bge_ef():
    """Return an OllamaEmbeddingFunction pointed at the local bge-m3 model."""
    from chromadb.utils.embedding_functions import OllamaEmbeddingFunction
    return OllamaEmbeddingFunction(
        url="http://localhost:11434/api/embeddings",
        model_name=EMBED_MODEL_V2,
    )


def get_collection_v2(delete_existing=False):
    """Return the atlas_memory_v2 Chroma collection using bge-m3.

    Separate collection from COLLECTION (atlas_memory/nomic) -- never touches
    the v1 collection, so v1 stays a reversible fallback.
    """
    import chromadb
    os.makedirs(CHROMA_DIR, exist_ok=True)
    client = chromadb.PersistentClient(path=CHROMA_DIR)
    ef = _bge_ef()
    if delete_existing:
        try:
            client.delete_collection(COLLECTION_V2)
            print(f"  Deleted existing collection '{COLLECTION_V2}' (rebuilding)")
        except Exception:
            pass
    return client.get_or_create_collection(
        COLLECTION_V2,
        embedding_function=ef,
        metadata={"hnsw:space": "cosine"},
    )


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _excluded(path):
    """Return True if this file should be skipped."""
    base = os.path.basename(path)
    # Index file (not a content memory)
    if base == "MEMORY.md":
        return True
    # Archived memories
    if os.sep + "_archive" + os.sep in path:
        return True
    # Leading-underscore files are meta ABOUT the corpus, not memories in it:
    # audit documents, and the retired-rules archive. The archive is the
    # important case. It holds the full text of every rule the 2026-09-03
    # audit retired, so indexing it as one document makes all 98 of them
    # retrievable again through a single hit, which is exactly the outcome
    # the audit existed to prevent. An _archive/ DIRECTORY was already
    # excluded; a leading-underscore FILE was not.
    if base.startswith("_"):
        return True
    # t-341: pre-UPDATE snapshots (scripts/apply_distill.py's
    # _snapshot_before_update) live in a sibling .snapshots/ dir -- these are
    # backup copies, not indexable memories, and must never be recalled as one.
    if os.sep + ".snapshots" + os.sep in path:
        return True
    return False


def _scan_dir(project, directory):
    """Yield (project, path) for every indexable .md file in directory.

    Exclusions are ANNOUNCED, not silent. Skipping a file means it can never
    be recalled, and a memory that silently vanishes from retrieval looks
    exactly like a memory that was never written. The leading-underscore
    rule is the one that can bite: it exists for the audit and archive docs,
    but nothing stops someone naming a real memory `_note.md` and losing it
    with no signal. MEMORY.md and the .snapshots/ backups are named
    individually because those two are unambiguous and would only be noise.
    """
    files = sorted(glob.glob(os.path.join(directory, "**", "*.md"), recursive=True))
    for f in files:
        if _excluded(f):
            base = os.path.basename(f)
            if base.startswith("_"):
                print("  [%s] NOT INDEXED (leading underscore = meta, not a memory): %s"
                      % (project, base), file=sys.stderr)
            continue
        yield project, f


def parse_md(path):
    """Parse an Atlas memory file -> (name, description, type, body)."""
    text = open(path, encoding="utf-8").read()
    name = os.path.splitext(os.path.basename(path))[0]
    description, mtype, body = "", "reference", text
    m = re.match(r"^---\s*\n(.*?)\n---\s*\n(.*)$", text, re.S)
    if m:
        fm, body = m.group(1), m.group(2)
        for line in fm.splitlines():
            s = line.strip()
            if s.startswith("name:"):
                name = s.split(":", 1)[1].strip()
            elif s.startswith("description:"):
                description = s.split(":", 1)[1].strip()
            elif s.startswith("type:"):
                mtype = s.split(":", 1)[1].strip()
    return name, description, mtype, body.strip()


def _nomic_ef():
    """Return an OllamaEmbeddingFunction pointed at the local nomic-embed-text model."""
    from chromadb.utils.embedding_functions import OllamaEmbeddingFunction
    return OllamaEmbeddingFunction(
        url="http://localhost:11434/api/embeddings",
        model_name="nomic-embed-text",
    )


def get_collection(delete_existing=False):
    """Return the atlas_memory Chroma collection using nomic-embed-text.

    Pass delete_existing=True to drop the old 384-dim collection and start
    fresh with 768-dim nomic embeddings (required on model switch).
    """
    import chromadb
    os.makedirs(CHROMA_DIR, exist_ok=True)
    client = chromadb.PersistentClient(path=CHROMA_DIR)
    ef = _nomic_ef()
    if delete_existing:
        try:
            client.delete_collection(COLLECTION)
            print(f"  Deleted existing collection '{COLLECTION}' (clearing old embeddings)")
        except Exception:
            pass  # did not exist yet; fine
    # hnsw:space=cosine - nomic-embed-text is cosine-trained; cosine > L2 for ranking
    return client.get_or_create_collection(
        COLLECTION,
        embedding_function=ef,
        metadata={"hnsw:space": "cosine"},
    )


# ---------------------------------------------------------------------------
# Commands
# ---------------------------------------------------------------------------
def cmd_index():
    # Delete the old collection so its pinned 384-dim embeddings don't conflict.
    col = get_collection(delete_existing=True)
    ids, docs, metas = [], [], []
    per_project = {}

    for project, directory in MEMORY_DIRS.items():
        if not os.path.isdir(directory):
            print(f"  SKIP  {project}: {directory} (not found)")
            continue
        count = 0
        for proj, fpath in _scan_dir(project, directory):
            name, desc, mtype, body = parse_md(fpath)
            doc_id = f"{proj}::{name}"
            ids.append(doc_id)
            # nomic-embed-text task prefix: search_document for indexing
            docs.append(f"search_document: [{proj}] {name}\n{desc}\n\n{body}")
            metas.append({
                "name": name,
                "type": mtype,
                "description": desc,
                "path": fpath,
                "project": proj,
            })
            count += 1
        per_project[project] = count

    if not ids:
        print("No memory files found across any directory.")
        return

    # Upsert in one shot - idempotent, stable IDs, safe to re-run
    col.upsert(ids=ids, documents=docs, metadatas=metas)

    print(f"Indexed {len(ids)} memories into collection '{COLLECTION}' at {CHROMA_DIR}")
    print()
    for proj, cnt in per_project.items():
        print(f"  {proj:10}: {cnt} docs")


def cmd_index_v2():
    """Reindex the full corpus into atlas_memory_v2 using bge-m3.

    Same chunking as cmd_index() (one doc per file, source markdown is
    canon) -- only the embedding model + collection differ. Does not touch
    the v1 'atlas_memory' collection.
    """
    col = get_collection_v2(delete_existing=True)
    ids, docs, metas = [], [], []
    per_project = {}

    for project, directory in MEMORY_DIRS.items():
        if not os.path.isdir(directory):
            print(f"  SKIP  {project}: {directory} (not found)")
            continue
        count = 0
        for proj, fpath in _scan_dir(project, directory):
            name, desc, mtype, body = parse_md(fpath)
            doc_id = f"{proj}::{name}"
            ids.append(doc_id)
            # bge-m3 has no nomic-style task prefix convention -- plain text.
            docs.append(f"[{proj}] {name}\n{desc}\n\n{body}")
            metas.append({
                "name": name,
                "type": mtype,
                "description": desc,
                "path": fpath,
                "project": proj,
            })
            count += 1
        per_project[project] = count

    if not ids:
        print("No memory files found across any directory.")
        return

    col.upsert(ids=ids, documents=docs, metadatas=metas)

    print(f"Indexed {len(ids)} memories into collection '{COLLECTION_V2}' "
          f"(model={EMBED_MODEL_V2}) at {CHROMA_DIR}")
    print()
    for proj, cnt in per_project.items():
        print(f"  {proj:10}: {cnt} docs")


def cmd_query_v2(q, k=5):
    col = get_collection_v2()
    res = col.query(query_texts=[q], n_results=k)
    if not res["ids"][0]:
        print("(empty index - run `index-v2` first)")
        return
    print(f"Query: {q!r}  (top {len(res['ids'][0])})\n")
    for i, (meta, dist) in enumerate(
            zip(res["metadatas"][0], res["distances"][0]), 1):
        print(f"  #{i}  [{meta.get('project', '?')}] {meta['name']}  "
              f"(type={meta['type']}, dist={dist:.3f})")
        if meta.get("description"):
            print(f"       {meta['description']}")


def cmd_fold_usage():
    """Fold logs/memory_usage.jsonl (appended by recall_hook.py's Phase 2
    live path, one line per injected memory per turn) into `use_count:` /
    `last_used:` frontmatter fields on the memories that were actually
    surfaced. Best-effort, additive-only -- never touches priority,
    description, or body. Safe to re-run; idempotent given the same log."""
    import json as _json
    import re as _re

    usage_log = os.path.join(_ATLAS_HOME, "logs", "memory_usage.jsonl")
    if not os.path.exists(usage_log):
        print(f"No usage log at {usage_log} yet -- nothing to fold.")
        return

    counts, last_used = {}, {}
    with open(usage_log, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                rec = _json.loads(line)
            except Exception:
                continue
            key = (rec.get("project"), rec.get("name"))
            counts[key] = counts.get(key, 0) + 1
            ts = rec.get("ts", "")
            if ts > last_used.get(key, ""):
                last_used[key] = ts

    updated = 0
    for (project, name), count in counts.items():
        directory = MEMORY_DIRS.get(project)
        if not directory:
            continue
        # Find the file whose frontmatter `name:` matches (filenames don't
        # always match the name field 1:1 -- see index policy notes).
        found = None
        for fpath in glob.glob(os.path.join(directory, "**", "*.md"), recursive=True):
            if _excluded(fpath):
                continue
            fname, _desc, _mtype, _body = parse_md(fpath)
            if fname == name:
                found = fpath
                break
        if not found:
            continue
        text = open(found, encoding="utf-8").read()
        m = _re.match(r"^---\s*\n(.*?)\n---\s*\n(.*)$", text, re.S)
        if not m:
            continue
        fm_lines = [l for l in m.group(1).splitlines()
                    if not l.startswith("use_count:") and not l.startswith("last_used:")]
        fm_lines.append(f"use_count: {count}")
        fm_lines.append(f"last_used: {last_used[(project, name)]}")
        new_text = "---\n" + "\n".join(fm_lines) + "\n---\n" + m.group(2)
        with open(found, "w", encoding="utf-8") as fh:
            fh.write(new_text)
        updated += 1

    print(f"Folded usage for {len(counts)} memories, updated {updated} files.")


def cmd_query(q, k=5):
    col = get_collection()
    # nomic-embed-text task prefix: search_query for retrieval
    res = col.query(query_texts=[f"search_query: {q}"], n_results=k)
    if not res["ids"][0]:
        print("(empty index - run `index` first)")
        return
    print(f"Query: {q!r}  (top {len(res['ids'][0])})\n")
    for i, (meta, dist) in enumerate(
            zip(res["metadatas"][0], res["distances"][0]), 1):
        print(f"  #{i}  [{meta.get('project', '?')}] {meta['name']}  "
              f"(type={meta['type']}, dist={dist:.3f})")
        if meta.get("description"):
            print(f"       {meta['description']}")


# ---------------------------------------------------------------------------
# Entrypoint
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    if len(sys.argv) < 2 or sys.argv[1] not in ("index", "query", "index-v2", "query-v2", "fold-usage"):
        print(__doc__)
        sys.exit(1)
    if sys.argv[1] == "index":
        cmd_index()
    elif sys.argv[1] == "index-v2":
        cmd_index_v2()
    elif sys.argv[1] == "fold-usage":
        cmd_fold_usage()
    else:
        k = 5
        args = sys.argv[2:]
        # last arg numeric? treat as k
        if args and args[-1].isdigit():
            k = int(args[-1])
            args = args[:-1]
        if sys.argv[1] == "query-v2":
            cmd_query_v2(" ".join(args) or "test", k=k)
        else:
            cmd_query(" ".join(args) or "test", k=k)
