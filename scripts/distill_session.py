#!/usr/bin/env python3
"""
Session write-back distiller for Atlas - safe core, propose-only.
=========================================================================
Turns LLM-authored candidate memories into curated memory operations
(ADD/UPDATE). Contract flipped in t-242: the LLM (Atlas) already knows
the session's lessons, so it authors the candidates - name/type/description/
BODY - and pipes them in as JSON. This script does only the mechanical part:

  - semantic recall via recall_detailed_v2 (bge-m3, atlas_memory_v2),
    ADVISORY ONLY, a duplicate warning shown on ADD cards. Never a control
    input (t-341: 0.48 was calibrated for relevance, not identity; reused
    as an auto-merge cutoff it clobbered memories silently).
  - explicit opt-in UPDATE via `updates: "<memory-name>"` on the candidate,
    resolved to a target file by an exact name match (t-341)
  - clean kebab slug generation (no list-marker/number/bold cruft)
  - folder routing by memory type, cwd (for `project` type), and the
    existing memory's own folder (for UPDATE, which never relocates)

It does NOT extract themes from prose and does NOT synthesize bodies. The
body is passed through VERBATIM - never truncated, never regex-mangled,
never emptied. An empty-body candidate is a hard error (stderr + skip).

Every candidate defaults to ADD. A candidate becomes UPDATE only when it
carries an explicit `updates: "<memory-name>"` field naming the memory it
lands on. If that name doesn't resolve to a real memory, the candidate is a
hard error (stderr + skip), it never silently falls back to ADD, so a
typo'd name is visible to the author instead of quietly becoming a
duplicate.

Input (stdin, JSON list), each candidate:
  { "name": "<optional kebab slug; cleaned/generated if absent or dirty>",
    "type": "feedback|project|user|reference",
    "description": "<one-line summary>",
    "body": "<full memory body text, verbatim>",
    "target_folder": "<optional override; else routed by type/cwd/UPDATE-target>",
    "updates": "<optional memory-name this candidate should UPDATE>" }

Output ops (same shape scripts/apply_distill.py consumes - do not change
one without the other):
  { op, name, type, description, body, target_folder,
    originSessionId, matched_memory, distance }
`name` is always the AUTHORED name (t-341: never overwritten by the target's
name). For UPDATE, `matched_memory` carries the target's own name/path, the
two are rendered side by side, never conflated. For ADD, `matched_memory` +
`distance`, when present, are an advisory nearest-neighbour duplicate
warning only, nothing reads them as a control signal.

No live session hook. No auto-write to canon. Propose-only.
"""

import sys
import os
_ATLAS_HOME = os.environ.get("ATLAS_HOME") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import json
import re

# Add facade to path
sys.path.insert(0, os.path.join(_ATLAS_HOME, "facade"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import memory_config  # noqa: E402
from atlas_memory import recall_detailed_v2, V2_DIST_THRESHOLD

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

VALID_TYPES = ("feedback", "project", "user", "reference")

# Memory type heuristics (fallback when the candidate omits/botches `type`)
FEEDBACK_KEYWORDS = ["rule", "lesson", "don't", "always", "never", "when", "pattern"]
PROJECT_KEYWORDS = ["project", "status", "planning", "state", "progress"]
USER_KEYWORDS = ["preference", "schedule", "routine", "setting"]


# ---------------------------------------------------------------------------
# Memory type classification (fallback heuristic)
# ---------------------------------------------------------------------------

def classify_type(name, description, body):
    """Classify a proposed memory into type: feedback, project, user, reference."""
    text = f"{name} {description} {body}".lower()

    feedback_hits = sum(1 for kw in FEEDBACK_KEYWORDS if kw in text)
    project_hits = sum(1 for kw in PROJECT_KEYWORDS if kw in text)
    user_hits = sum(1 for kw in USER_KEYWORDS if kw in text)

    if "feedback" in name or "lesson" in name or feedback_hits > project_hits + user_hits:
        return "feedback"
    elif "project" in name or project_hits > feedback_hits + user_hits:
        return "project"
    elif "routine" in name or "schedule" in name or user_hits > feedback_hits + project_hits:
        return "user"
    else:
        return "reference"


# ---------------------------------------------------------------------------
# Project root -> folder key
#
# Read from the shared memory config (scripts/memory_config.py): the
# "project_roots" map in $ATLAS_MEMORY_CONFIG, or just the repo itself by
# default. Explicit and readable beats a clever decode of directory names.
#
# test_route_target_folder_keys_are_in_default_folders (in
# test_distill_session.py) guards this map from drifting out of sync with the
# folder key set in apply_distill.py.
# ---------------------------------------------------------------------------

PROJECT_ROOTS = memory_config.project_roots()


def infer_project_folder(cwd=None):
    """Infer the folder key for the current working directory via
    longest-prefix match against PROJECT_ROOTS. A nested subdirectory
    routes to its project (e.g. example-monorepo/apps/example-mobile/foo -> "example-mobile", not
    "example-monorepo", because that root is a longer prefix match).

    Returns None when cwd matches no known project root -- the caller must
    treat that as "no inference possible" and fall back to "home", never
    to a specific unrelated project.
    """
    resolved = os.path.realpath(cwd if cwd is not None else os.getcwd())
    best_key, best_len = None, -1
    for root, key in PROJECT_ROOTS.items():
        root_real = os.path.realpath(root)
        if resolved == root_real or resolved.startswith(root_real + os.sep):
            if len(root_real) > best_len:
                best_key, best_len = key, len(root_real)
    return best_key


def route_target_folder(mtype, cwd=None, matched_memory=None):
    """Route a memory to its target folder.

    UPDATE (matched_memory is set): the folder the existing memory ALREADY
    lives in wins, unconditionally -- an update must never relocate a
    memory across folders, regardless of type or cwd.

    ADD, feedback/user: home (cross-project lessons & user prefs).
    ADD, project: infer from cwd via PROJECT_ROOTS (longest-prefix). Falls
    back to "home" -- never "atlas-agent-kit" -- when cwd matches no known project
    root. A hardcoded "atlas-agent-kit" here was the actual bug: every project
    memory landed in a real, plausible-looking folder regardless of which
    project it was about, so misrouting never errored and never looked
    wrong at a glance.
    ADD, reference (or anything else): home.
    """
    if matched_memory:
        # "?" is find_duplicates()'s placeholder for missing metadata, not
        # a real folder key -- never emit it, fall through to type/cwd
        # routing instead of handing the applier an unroutable target.
        folder = matched_memory.get("project")
        if folder and folder != "?":
            return folder
    if mtype in ("feedback", "user"):
        return "home"
    elif mtype == "project":
        return infer_project_folder(cwd) or "home"
    else:
        return "home"


# ---------------------------------------------------------------------------
# Slug cleaning
# ---------------------------------------------------------------------------

def clean_slug(text):
    """Turn a candidate name (possibly dirty: list markers, numbers, bold,
    underscores) into a clean kebab slug. `5. **Strict MCP Config**` ->
    `strict-mcp-config`. Never returns empty."""
    s = (text or "").strip().lower()
    s = s.replace("**", "").replace("*", "").replace("`", "")
    # Strip leading list markers / digits / punctuation (e.g. "- 3. ", "5__")
    s = re.sub(r"^[\s\d.)\](_\-*#>+:]+", "", s)
    # Everything non-alphanumeric collapses to a single dash
    s = re.sub(r"[^a-z0-9]+", "-", s)
    s = re.sub(r"-{2,}", "-", s).strip("-")
    return s[:60].rstrip("-") or "memory"


# ---------------------------------------------------------------------------
# Dedup via semantic recall (bge-m3 / atlas_memory_v2)
# ---------------------------------------------------------------------------

def find_duplicates(query, k=3, raise_on_error=False):
    """
    Call recall_detailed_v2() to find near-duplicate memories.

    Returns list of {name, description, project, path, distance, type}.
    On error (no index, chroma unavailable), return [] - graceful ADD path.
    recall_detailed_v2 doesn't return 'type', so we parse it from the file.
    """
    try:
        results = recall_detailed_v2(query, k=k)
    except Exception as e:
        if raise_on_error:
            raise
        # Graceful degradation (everything becomes ADD) - but NEVER silently:
        # a dead recall path is how dedup rot hid before (t-242 defect 2).
        print(f"[distill] WARN: semantic recall unavailable "
              f"({type(e).__name__}: {e}) - dedup skipped, proposing ADD",
              file=sys.stderr)
        return []
    for r in results:
        fpath = r.get("path", "")
        r["type"] = "reference"  # default
        if fpath and os.path.isfile(fpath):
            try:
                text = open(fpath, encoding="utf-8").read()
                m = re.match(r"^---\s*\n(.*?)\n---", text, re.S)
                if m:
                    type_match = re.search(r"^\s*type:\s*(\w+)", m.group(1), re.M)
                    if type_match:
                        r["type"] = type_match.group(1)
            except Exception:
                pass
    return results


def _as_matched_memory(rec):
    """Normalize one find_duplicates() result into the matched_memory shape
    (name/description/project/path/type)."""
    return {
        "name": rec["name"],
        "description": rec.get("description", ""),
        "project": rec.get("project", "?"),
        "path": rec.get("path", ""),
        "type": rec.get("type", "reference"),
    }


def resolve_update_target(updates_name):
    """Resolve an explicit `updates: "<name>"` opt-in to its memory file.

    Reuses find_duplicates() (the same semantic-recall path the old
    auto-match used) to locate candidates, but ONLY accepts an EXACT
    name match (slug-insensitive) among the results -- semantic proximity
    alone is never enough to pick a write target. Returns the matched_memory
    dict, or None if no exact match was found (the caller must treat that as
    a hard error, never a silent fall-back to ADD).
    """
    target_slug = clean_slug(updates_name)
    matches = find_duplicates(updates_name, k=10)
    for m in matches:
        if clean_slug(m.get("name", "")) == target_slug:
            return _as_matched_memory(m)
    return None


# ---------------------------------------------------------------------------
# Proposed memory operation
# ---------------------------------------------------------------------------

def propose_op(op, name, description, body, mtype, target_folder,
               origin_session_id, matched_memory=None, distance=None):
    """Build one proposed memory operation - the exact shape apply_distill.py
    consumes: op/name/type/description/body/target_folder/originSessionId/
    matched_memory/distance."""
    return {
        "op": op,
        "name": name,
        "type": mtype,
        "description": description,
        "body": body,
        "target_folder": target_folder,
        "originSessionId": origin_session_id,
        "matched_memory": matched_memory,
        "distance": distance,
    }


# ---------------------------------------------------------------------------
# Candidate distiller
# ---------------------------------------------------------------------------

def distill(candidates, origin_session_id="<unknown>", verbose=False, cwd=None):
    """
    Turn LLM-authored candidate memories into proposed ops (ADD/UPDATE).

    Args:
      candidates: list of candidate dicts (see module docstring for shape)
      origin_session_id: session UUID for tracing
      verbose: print debug output to stderr
      cwd: working directory used for project-folder inference on ADD
        `project`-type candidates with no explicit target_folder. Defaults
        to os.getcwd(); overridable for tests.

    Returns:
      list of proposed ops in apply_distill.py's input shape.
    """
    ops = []
    # Track ADD slugs already emitted THIS batch. apply_add's same-session
    # idempotency key is (name, target_folder, originSessionId) alone - body
    # blind - so two distinct novel candidates that clean to the same
    # fallback slug (e.g. both -> "memory") would collide and the second
    # body would be silently dropped as noop-idempotent. Suffix collisions
    # within the batch so every ADD gets a unique name.
    seen_add_slugs = {}

    for i, cand in enumerate(candidates):
        if not isinstance(cand, dict):
            print(f"[distill] SKIP candidate #{i}: not an object", file=sys.stderr)
            continue

        raw_name = (cand.get("name") or "").strip()
        description = (cand.get("description") or "").strip()
        body = cand.get("body") or ""

        # Empty body is a hard error - the LLM must author the body upstream.
        if not body.strip():
            label = raw_name or description or f"#{i}"
            print(f"[distill] SKIP {label!r}: empty body - candidates must "
                  f"arrive with the full body text authored", file=sys.stderr)
            continue

        # --- recall: ADVISORY duplicate warning only, never a control input --
        # (t-341: V2_DIST_THRESHOLD was calibrated for relevance/"worth
        # showing", not identity/"is this the same memory" -- at 179 measured
        # memories the same-topic/different-topic distance classes overlap,
        # so no distance cutoff can safely decide ADD vs UPDATE by itself.)
        query = description or raw_name
        matches = find_duplicates(query, k=3)
        nearest = matches[0] if matches else None
        nearest_distance = nearest["distance"] if nearest else None

        updates_name = (cand.get("updates") or "").strip()

        if updates_name:
            # --- explicit opt-in UPDATE: author named a real target ----------
            target = resolve_update_target(updates_name)
            if target is None:
                label = raw_name or description or f"#{i}"
                print(f"[distill] SKIP {label!r}: updates target {updates_name!r} "
                      f"not found -- check the name (never silently falls back to ADD)",
                      file=sys.stderr)
                continue
            op_kind = "UPDATE"
            matched_memory = target
            # Authored name preserved distinct from the target's own name
            # (t-341 defect: this used to be overwritten with the target's
            # name, which is why a clobber displayed the TARGET's name in
            # the rail and the destruction was invisible at approve time).
            name = clean_slug(raw_name or description)
            distance = None  # explicit opt-in, not proximity-driven
        else:
            # --- default: ADD, with an advisory nearest-neighbour warning ----
            op_kind = "ADD"
            matched_memory = _as_matched_memory(nearest) if nearest is not None else None
            distance = nearest_distance
            name = clean_slug(raw_name or description)
            if name in seen_add_slugs:
                seen_add_slugs[name] += 1
                name = f"{name}-{seen_add_slugs[name]}"
            else:
                seen_add_slugs[name] = 1

        # --- type: candidate's if valid, else heuristic fallback --------------
        mtype = cand.get("type")
        if mtype not in VALID_TYPES:
            mtype = classify_type(name, description, body)

        # --- folder: candidate override, else routed by type/cwd/UPDATE-target -
        target_folder = (cand.get("target_folder") or "").strip() or route_target_folder(
            mtype, cwd=cwd,
            matched_memory=matched_memory if op_kind == "UPDATE" else None,
        )

        if verbose:
            print(f"[distill] {op_kind} {name} (distance="
                  f"{'-' if distance is None else f'{distance:.3f}'})", file=sys.stderr)

        ops.append(propose_op(
            op=op_kind,
            name=name,
            description=description or raw_name,
            body=body,  # VERBATIM - never synthesized, truncated, or mangled
            mtype=mtype,
            target_folder=target_folder,
            origin_session_id=origin_session_id,
            matched_memory=matched_memory,
            distance=distance,
        ))

    return ops


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def main():
    """
    CLI: echo '<candidates JSON>' | distill_session.py --stdin --session-id <id> [--json]

    Or:  distill_session.py '<candidates JSON>' --session-id <id> [--json]
    """
    import argparse

    parser = argparse.ArgumentParser(
        description="Distill LLM-authored candidate memories into ops (propose-only)")
    parser.add_argument("candidates", nargs="?", help="Candidates JSON (list)")
    parser.add_argument("--stdin", action="store_true", help="Read candidates JSON from stdin")
    parser.add_argument("--session-id", default="<unknown>", help="Session UUID for tracing")
    parser.add_argument("--json", action="store_true", help="Output JSON (default: human-readable)")
    parser.add_argument("--verbose", "-v", action="store_true", help="Debug output (stderr)")

    args = parser.parse_args()

    if args.stdin:
        raw = sys.stdin.read()
    elif args.candidates:
        raw = args.candidates
    else:
        parser.print_help()
        sys.exit(1)

    try:
        candidates = json.loads(raw)
    except json.JSONDecodeError as e:
        print(f"[distill] ERROR: input is not valid JSON: {e}", file=sys.stderr)
        sys.exit(1)
    if not isinstance(candidates, list):
        print("[distill] ERROR: input must be a JSON LIST of candidate objects",
              file=sys.stderr)
        sys.exit(1)

    ops = distill(candidates, origin_session_id=args.session_id, verbose=args.verbose)

    if args.json:
        # Full op shape, matched_memory included - this JSON is exactly what
        # Stage 3 (apply_distill.py) consumes after the user's approval.
        print(json.dumps(ops, indent=2))
    else:
        print(f"\n=== PROPOSED MEMORY OPERATIONS ({len(ops)} total) ===\n")
        for i, op in enumerate(ops, 1):
            print(f"{i}. [{op['op']}] {op['name']} ({op['type']})")
            if op["description"]:
                print(f"   Description: {op['description']}")
            if op["op"] == "UPDATE" and op["matched_memory"]:
                mm = op["matched_memory"]
                print(f"   Appends to: {mm['name']} ({mm['type']} in {mm['project']})")
            elif op["matched_memory"]:
                mm = op["matched_memory"]
                dist = f"{op['distance']:.3f}" if op["distance"] is not None else "?"
                print(f"   Duplicate warning (advisory, not a control input): "
                      f"nearest is {mm['name']} at distance {dist}")
            print(f"   Target folder: {op['target_folder']}")
            body_preview = op["body"].strip().split("\n")[0]
            print(f"   Body (verbatim, {len(op['body'])} chars): {body_preview[:80]}")
            print()


if __name__ == "__main__":
    main()
