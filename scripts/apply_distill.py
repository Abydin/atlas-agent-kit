#!/usr/bin/env python3
"""
apply_distill.py - apply machinery for APPROVED /distill memory-write proposals.
=========================================================================
Executes ops shaped exactly like distill_session.py's propose_op() output,
AFTER the user has approved each one by hand. Never call apply_op() on an
unapproved proposal - that gate lives in the /distill skill, not here.

    ADD    -> write a new memory .md (frontmatter: name/description/metadata.type/
              originSessionId) into the routed target_folder, + append a one-line
              pointer to that folder's MEMORY.md (skip if already indexed).
    UPDATE -> merge into the matched memory file WITHOUT clobbering existing
              content: preserve frontmatter, append the new body under a dated
              marker. Stamps originSessionId if the memory predates this scheme.
    NOOP   -> no-op. Nothing is written, nothing is touched.

Idempotent: re-applying the exact same approved op never duplicates a file, a
MEMORY.md pointer line, or an appended UPDATE section (dedup keyed off
originSessionId + body hash - origin alone is body-blind and would drop a
second DISTINCT memory born in the same session).

SAFETY / test seam: set DISTILL_MEMORY_ROOT to redirect ALL target_folder
writes under a single directory (e.g. a tmpdir). Tests MUST set this - never
run apply_op() against real canon in a test. Production (the real /distill
skill) leaves it unset, which resolves the real per-project memory folders
mirrored from facade/atlas_memory.py's _ALL_MEMORY_DIRS.
"""
import os
import re
import hashlib
import datetime

import sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import memory_config  # noqa: E402

# Folder key -> directory, from the shared memory config (see memory_config.py).
# Resolved at import time; DISTILL_MEMORY_ROOT still overrides every folder for tests.
_DEFAULT_FOLDERS = memory_config.memory_folders()


def _known_roots():
    """Realpaths of every folder a write is ever allowed to land under: each
    _DEFAULT_FOLDERS entry, plus DISTILL_MEMORY_ROOT (the test seam) when set.
    Computed fresh each call so an env-scoped DISTILL_MEMORY_ROOT set mid-test
    is always picked up (no stale caching across the module's lifetime)."""
    candidates = list(_DEFAULT_FOLDERS.values())
    root_override = os.environ.get("DISTILL_MEMORY_ROOT")
    if root_override:
        candidates.append(root_override)
    # Existing directory roots only. realpath(nonexistent/../existing)
    # can otherwise claim a directory the kernel cannot actually reach.
    # ADD creates legitimate new roots before a subsequent UPDATE needs them.
    roots = []
    for candidate in candidates:
        expanded = os.path.expanduser(candidate)
        if os.path.isdir(expanded):
            roots.append(os.path.realpath(expanded))
    return roots


def _assert_under_known_root(path):
    """True iff `path`'s realpath lives under one of the known memory roots
    (the real per-project memory folders, or DISTILL_MEMORY_ROOT in tests).
    A poisoned UPDATE op carrying an out-of-tree matched_memory.path (e.g.
    ~/.claude/CLAUDE.md) must never be writable - this is the confinement
    check apply_update calls before ever opening the target for write."""
    real = os.path.realpath(os.path.expanduser(path))
    return any(real == root or real.startswith(root + os.sep) for root in _known_roots())


def resolve_folder(target_folder):
    """Resolve a target_folder name ('home', 'atlas-agent-kit', ...) to its memory dir.

    DISTILL_MEMORY_ROOT env var, if set, redirects every folder under a single
    root (e.g. <root>/home/, <root>/atlas-agent-kit/) -- the test seam. Unset in
    production; never set it there.
    """
    root = os.environ.get("DISTILL_MEMORY_ROOT")
    if root:
        path = os.path.join(os.path.expanduser(root), target_folder)
    else:
        # No silent fallback. An unknown name used to land in `home`, which
        # quietly filed a project's memory into the wrong store -- and the
        # only signal was the pointer showing up somewhere nobody reads.
        if target_folder not in _DEFAULT_FOLDERS:
            raise KeyError(
                f"unknown target_folder {target_folder!r}; "
                f"known: {', '.join(sorted(_DEFAULT_FOLDERS))}"
            )
        path = os.path.expanduser(_DEFAULT_FOLDERS[target_folder])
    os.makedirs(path, exist_ok=True)
    return path


def _slugify(name):
    return re.sub(r"[^\w\-]", "-", name.strip().lower()).strip("-") or "memory"


def _titleize(name):
    """Turn a memory filename-slug into a readable MEMORY.md pointer title."""
    base = re.sub(r"^(feedback|project|reference|user|idea)-", "", name)
    words = base.replace("-", " ").replace("_", " ").strip()
    return (words[:1].upper() + words[1:]) if words else name


def _body_hash(body):
    """8-char sha256 of a proposal body - the ONE idempotency-key scheme shared
    by ADD and UPDATE. Never fork this into a second hashing scheme."""
    return hashlib.sha256(body.encode("utf-8")).hexdigest()[:8]


def _split_frontmatter(text):
    """Return (frontmatter_block_text, body_text). frontmatter_block_text is
    the raw text BETWEEN the --- markers (no markers), body is everything after."""
    m = re.match(r"^---\s*\n(.*?)\n---\s*\n?(.*)$", text, re.S)
    if not m:
        return "", text
    return m.group(1), m.group(2)


def _render_new_memory(name, description, mtype, body, origin_session_id):
    lines = [
        "---",
        f"name: {name}",
        f"description: {description}",
        "metadata:",
        f"  type: {mtype}",
        f"originSessionId: {origin_session_id}",
        "---",
        "",
        body.strip(),
        "",
    ]
    return "\n".join(lines)


def _append_pointer(folder, name, description):
    """Append a one-line MEMORY.md pointer, unless the file is already indexed."""
    path = os.path.join(folder, "MEMORY.md")
    link_marker = f"({name}.md)"
    existing = ""
    if os.path.isfile(path):
        existing = open(path, encoding="utf-8").read()
        if link_marker in existing:
            return False  # already indexed -- idempotent, do nothing
    else:
        existing = "# Memory Index\n\n"
    title = _titleize(name)
    line = f"- [{title}]({name}.md) - {description}\n"
    with open(path, "w" if not os.path.isfile(path) else "a", encoding="utf-8") as fh:
        if os.path.isfile(path) and existing and not existing.endswith("\n"):
            fh.write("\n")
        if not os.path.isfile(path):
            fh.write(existing)
        fh.write(line)
    return True


def _existing_add_matches(path, origin, body_hash):
    """True iff `path` already holds THIS approved ADD: same originSessionId in
    the frontmatter AND same body hash. Origin alone is body-blind (t-243) -
    two distinct memories from one session must both survive."""
    if not os.path.isfile(path):
        return False
    fm_text, body = _split_frontmatter(open(path, encoding="utf-8").read())
    same_origin = re.search(rf"^originSessionId:\s*{re.escape(origin)}\s*$", fm_text, re.M)
    return bool(same_origin) and _body_hash(body.strip()) == body_hash


def apply_add(op):
    """Write a brand-new memory file + MEMORY.md pointer. Idempotent on
    originSessionId + body hash (NOT origin alone)."""
    name = _slugify(op["name"])
    folder = resolve_folder(op["target_folder"])
    path = os.path.join(folder, f"{name}.md")
    origin = op["originSessionId"]
    # Hash the stripped body: _render_new_memory writes body.strip(), so the
    # stripped form is what a re-read of the file can be compared against.
    body_hash = _body_hash(op["body"].strip())

    if _existing_add_matches(path, origin, body_hash):
        # Same approved proposal re-applied (origin + body match) -- file already
        # there; just make sure the index pointer exists too (append_pointer is
        # itself dedup'd).
        _append_pointer(folder, name, op["description"])
        return {"status": "noop-idempotent", "path": path}

    if os.path.isfile(path):
        # A real file collision that isn't the idempotent same-origin/same-body
        # case handled above (D1): ALWAYS suffix by body-hash rather than
        # clobbering -- whether it's the same session proposing a second
        # distinct memory, or a DIFFERENT session's distinct memory landing on
        # the same slug. Clobbering a cross-session collision was a silent
        # data-loss bug: file `foo.md` from session A would be overwritten by
        # a semantically-unrelated ADD `foo` from session B.
        name = f"{name}-{body_hash}"
        path = os.path.join(folder, f"{name}.md")
        if _existing_add_matches(path, origin, body_hash):
            _append_pointer(folder, name, op["description"])
            return {"status": "noop-idempotent", "path": path}

    content = _render_new_memory(name, op["description"], op["type"], op["body"], origin)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(content)
    _append_pointer(folder, name, op["description"])
    return {"status": "added", "path": path}


MAX_SNAPSHOTS_PER_MEMORY = 5


def _snapshot_before_update(real_path):
    """Copy `real_path`'s CURRENT content into a sibling .snapshots/ dir
    before an UPDATE appends to it (t-341 item 5).

    Every memory dir but atlas-agent-kit's own is a plain cloud-synced symlink with zero
    version control (verified: of 9 memory dirs, 1 is a git repo, last
    commit weeks stale) -- there is no other recovery path for a bad merge.

    `real_path` MUST already be the resolved real path (never the symlink),
    so the snapshot lands beside the actual file rather than wherever the
    symlink happens to point today. Bounds retention to
    MAX_SNAPSHOTS_PER_MEMORY per memory name, pruning the oldest first, so
    this can never grow without limit.
    """
    real_dir = os.path.dirname(real_path)
    snap_dir = os.path.join(real_dir, ".snapshots")
    os.makedirs(snap_dir, exist_ok=True)
    base = os.path.splitext(os.path.basename(real_path))[0]
    ts = datetime.datetime.now().strftime("%Y%m%dT%H%M%S%f")
    snap_path = os.path.join(snap_dir, f"{base}.{ts}.md")
    with open(real_path, encoding="utf-8") as src:
        content = src.read()
    with open(snap_path, "w", encoding="utf-8") as dst:
        dst.write(content)
    _prune_snapshots(snap_dir, base)
    return snap_path


def _prune_snapshots(snap_dir, base):
    """Keep only the newest MAX_SNAPSHOTS_PER_MEMORY snapshots for `base`."""
    prefix = f"{base}."
    matches = sorted(
        f for f in os.listdir(snap_dir) if f.startswith(prefix) and f.endswith(".md")
    )
    excess = len(matches) - MAX_SNAPSHOTS_PER_MEMORY
    # Guard excess <= 0: matches[:excess] with a NEGATIVE excess is a
    # from-the-end slice in Python, not a no-op -- it would delete real
    # snapshots while under the retention bound. Only prune when over it.
    if excess <= 0:
        return
    for old in matches[:excess]:
        try:
            os.remove(os.path.join(snap_dir, old))
        except OSError:
            pass


def apply_update(op):
    """Merge into an existing memory file without clobbering it. Idempotent."""
    matched = op.get("matched_memory") or {}
    path = matched.get("path")
    if not path or not os.path.isfile(path):
        # No file to merge into -- fall back to ADD rather than silently dropping content.
        return apply_add(op)

    # M1: confine the write to a known memory root BEFORE ever opening the
    # target. A poisoned matched_memory.path pointing outside every known
    # root (e.g. ~/.claude/CLAUDE.md) is a persistent prompt-injection vector
    # if honored -- refuse loudly rather than falling back to ADD (a
    # confinement failure is not "no file to merge into", it's an attack).
    if not _assert_under_known_root(path):
        return {"status": "refused-out-of-root", "path": path}

    # Every memory root is an cloud-synced symlink (see feedback-resolve-symlink-
    # before-writing) -- resolve to the REAL path before reading/writing so
    # the snapshot (and the write itself) lands beside the actual file.
    path = os.path.realpath(path)

    origin = op["originSessionId"]
    text = open(path, encoding="utf-8").read()
    fm_text, body = _split_frontmatter(text)

    body_hash = _body_hash(op["body"])
    marker = f"<!-- distill:{origin}:{body_hash} -->"
    if marker in body:
        return {"status": "noop-idempotent", "path": path}

    # Stamp originSessionId onto the frontmatter if this memory predates it.
    if not re.search(r"^originSessionId:", fm_text, re.M):
        fm_text = fm_text.rstrip("\n") + f"\noriginSessionId: {origin}"

    date = datetime.date.today().isoformat()
    appended = (
        f"\n\n{marker}\n"
        f"**Update {date} (session {origin}):** {op['body'].strip()}\n"
    )
    new_text = f"---\n{fm_text}\n---\n{body.rstrip()}{appended}"
    snapshot_path = _snapshot_before_update(path)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(new_text)
    return {"status": "updated", "path": path, "snapshot": snapshot_path}


def apply_op(op):
    """Dispatch a single APPROVED proposal to the right executor.

    Caller (the /distill skill) is responsible for the human-approval gate --
    this function assumes op has already been shown to and approved by the user.
    """
    kind = op.get("op")
    if kind == "ADD":
        return apply_add(op)
    if kind == "UPDATE":
        return apply_update(op)
    if kind == "NOOP":
        return {"status": "skipped", "path": None}
    raise ValueError(f"unknown op kind: {kind!r}")


def apply_all(ops):
    """Apply a list of APPROVED ops in order. Returns one result dict per op."""
    return [apply_op(op) for op in ops]


def main():
    """
    CLI: apply_distill.py <approved_ops.json>

    approved_ops.json is a JSON list of op dicts (the SAME shape distill_session.py
    proposes), already filtered down to only what the user approved. Reads from
    stdin if no path given.
    """
    import sys
    import json

    path = sys.argv[1] if len(sys.argv) > 1 else None
    raw = open(path, encoding="utf-8").read() if path else sys.stdin.read()
    ops = json.loads(raw)
    results = apply_all(ops)
    for op, result in zip(ops, results):
        print(f"[{result['status']}] {op.get('name')} -> {result.get('path')}")


if __name__ == "__main__":
    main()
