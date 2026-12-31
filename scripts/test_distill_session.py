#!/usr/bin/env python3
"""
test_distill_session.py - unit tests for scripts/distill_session.py (the /distill
propose machinery: LLM-authored candidates in -> ADD/UPDATE ops out).

Contract under test (t-242, redesigned t-341): the LLM authors structured
candidate memories (name/type/description/body/target_folder/updates) as
JSON; distill_session.py does the mechanical part only -- semantic recall
via recall_detailed_v2 (bge-m3) as an ADVISORY duplicate warning (never a
control input), explicit opt-in UPDATE resolution by name, clean slug
generation, folder routing. It must NEVER synthesize, truncate, or empty a
body.

t-341 design change: V2_DIST_THRESHOLD was calibrated for RELEVANCE
("worth showing"), not IDENTITY ("is this the same memory") -- reusing it as
an auto-merge cutoff silently clobbered memories. Every candidate now
defaults to ADD; a candidate becomes UPDATE only via an explicit
`updates: "<memory-name>"` field, resolved to a target by an EXACT name
match. Distance is never a control input again -- it is advisory metadata
surfaced on ADD cards as a duplicate warning.

recall_detailed_v2 is MOCKED here (deterministic hits/misses) so these tests
never depend on a live Chroma/Ollama index -- and never silently pass because
the real path was unavailable. The live-index path is exercised manually via
the CLI (see t-242/t-341 verification evidence).

SAFETY: propose-only module -- nothing here writes to canon by design.

Run: python3 scripts/test_distill_session.py   (no pytest; plain asserts)
"""
import io
import json
import os
_ATLAS_HOME = os.environ.get("ATLAS_HOME") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import sys
import tempfile
import contextlib
from unittest.mock import patch

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

failures = []


def check(name, cond):
    status = "PASS" if cond else "FAIL"
    print(f"  [{status}] {name}")
    if not cond:
        failures.append(name)


def _import():
    sys.modules.pop("distill_session", None)
    import distill_session  # noqa
    return distill_session


def _seed_memory_file(tmpdir, name, description, mtype, body):
    path = os.path.join(tmpdir, f"{name}.md")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(
            f"---\nname: {name}\ndescription: {description}\n"
            f"metadata:\n  type: {mtype}\n---\n\n{body}\n"
        )
    return path


REQUIRED_OP_KEYS = {
    "op", "name", "type", "description", "body",
    "target_folder", "originSessionId", "matched_memory", "distance",
}


def test_default_is_add_even_when_a_near_match_exists():
    """t-341: a candidate with NO `updates` field is ADD, even when recall
    returns a near-identical existing memory. Distance must never flip this
    to UPDATE on its own -- that was the silent-clobber bug."""
    print("\ntest_default_is_add_even_when_a_near_match_exists")
    ds = _import()
    with tempfile.TemporaryDirectory() as tmp:
        seed_path = _seed_memory_file(
            tmp, "feedback-no-em-dashes-everywhere",
            "no em dashes in anything written for the user",
            "feedback",
            "No em dashes anywhere. Use period/comma/middot instead.",
        )
        ds.recall_detailed_v2 = lambda query, k=5: [{
            "name": "feedback-no-em-dashes-everywhere",
            "description": "no em dashes in anything written for the user",
            "project": "home",
            "path": seed_path,
            "distance": 0.05,  # very close -- would have auto-merged pre-t-341
        }]
        candidates = [{
            "name": "no-em-dashes",
            "type": "feedback",
            "description": "Never use em dashes in content written for the user",
            "body": "**Why:** He banned em dashes everywhere, not just resumes.",
        }]
        ops = ds.distill(candidates, origin_session_id="sess-t1")
        check("exactly one op emitted", len(ops) == 1)
        op = ops[0]
        check("op is ADD (distance alone never triggers UPDATE)", op["op"] == "ADD")
        check("authored name kept, not overwritten by the near-match's name",
              op["name"] == "no-em-dashes")
        check("matched_memory carries the near-match as an advisory duplicate warning",
              (op["matched_memory"] or {}).get("name") == "feedback-no-em-dashes-everywhere")
        check("distance is surfaced (advisory) even though it controls nothing",
              op["distance"] == 0.05)
        check("op shape matches apply_distill contract", set(op.keys()) == REQUIRED_OP_KEYS)


def test_explicit_updates_field_resolves_to_target_by_exact_name():
    """A candidate carrying `updates: "<name>"` becomes UPDATE, resolved to
    the memory whose name EXACTLY matches (slug-insensitive) -- not merely
    the nearest neighbour."""
    print("\ntest_explicit_updates_field_resolves_to_target_by_exact_name")
    ds = _import()
    with tempfile.TemporaryDirectory() as tmp:
        seed_path = _seed_memory_file(
            tmp, "feedback-verify-before-done",
            "verify before claiming done", "feedback",
            "Always run the test before claiming done.",
        )
        # find_duplicates is called with the `updates` name as the query;
        # return a small result set including the exact target plus noise.
        ds.recall_detailed_v2 = lambda query, k=5: [
            {"name": "unrelated-memory", "description": "noise",
             "project": "home", "path": "/nonexistent", "distance": 0.30},
            {"name": "feedback-verify-before-done", "description": "verify before claiming done",
             "project": "home", "path": seed_path, "distance": 0.02},
        ]
        candidates = [{
            "name": "evidence-before-assertions",  # authored name, distinct from target
            "type": "feedback",
            "description": "New extension: evidence before assertions applies to reviews too",
            "body": "**Update:** the rule extends to code review comments, not just claims.",
            "updates": "feedback-verify-before-done",
        }]
        ops = ds.distill(candidates, origin_session_id="sess-t2")
        check("exactly one op emitted", len(ops) == 1)
        op = ops[0]
        check("op is UPDATE", op["op"] == "UPDATE")
        check("authored name preserved distinct from the target's name",
              op["name"] == "evidence-before-assertions")
        check("matched_memory carries the TARGET's own name",
              (op["matched_memory"] or {}).get("name") == "feedback-verify-before-done")
        check("matched_memory carries the target's real path",
              (op["matched_memory"] or {}).get("path") == seed_path)
        check("distance is None for an explicit opt-in update (not proximity-driven)",
              op["distance"] is None)
        check("op shape matches apply_distill contract", set(op.keys()) == REQUIRED_OP_KEYS)


def test_updates_field_with_no_exact_match_is_a_hard_error_not_add():
    """A typo'd/nonexistent `updates` name must be reported as an error and
    the candidate skipped -- it must NEVER silently fall back to ADD (that
    would hide the typo and the author would never learn the name was wrong)."""
    print("\ntest_updates_field_with_no_exact_match_is_a_hard_error_not_add")
    ds = _import()
    ds.recall_detailed_v2 = lambda query, k=5: [
        {"name": "some-other-memory", "description": "not the target",
         "project": "home", "path": "/nonexistent", "distance": 0.40},
    ]
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        ops = ds.distill([{
            "name": "typo-update",
            "type": "feedback",
            "description": "meant to update a real memory",
            "body": "Body text.",
            "updates": "feedback-verify-before-donee",  # typo, doesn't exist
        }], origin_session_id="sess-t3")
    check("no op emitted for the unresolvable update", len(ops) == 0)
    stderr_text = err.getvalue()
    check("stderr reports the update target was not found",
          "not found" in stderr_text.lower() and "feedback-verify-before-donee" in stderr_text)


def test_project_memory_routes_by_cwd_not_hardcoded_kit():
    """A configured project cwd routes to its longest matching folder, not
    a hardcoded kit. Use a synthetic config: example-app isn't installed by
    default in the public kit."""
    print("\ntest_project_memory_routes_by_cwd_not_hardcoded_kit")
    with tempfile.TemporaryDirectory() as tmp:
        app = os.path.join(tmp, "code", "example-app")
        mobile = os.path.join(app, "apps", "mobile")
        cfg = os.path.join(tmp, "memory-config.json")
        with open(cfg, "w", encoding="utf-8") as f:
            json.dump({
                "folders": {
                    "home": os.path.join(tmp, "memory-home"),
                    "example-app": os.path.join(tmp, "memory-app"),
                    "example-mobile": os.path.join(tmp, "memory-mobile"),
                },
                "project_roots": {app: "example-app", mobile: "example-mobile"},
            }, f)
        with patch.dict(os.environ, {"ATLAS_MEMORY_CONFIG": cfg}):
            ds = _import()
            ds.recall_detailed_v2 = lambda query, k=5: []
            candidate = {
                "type": "project",
                "description": "Synthetic application field rollout status",
                "body": "Example application fields shipped to staging.",
            }
            for cwd, expected in (
                (os.path.join(app, "some", "nested", "subdir"), "example-app"),
                (os.path.join(mobile, "some", "nested", "subdir"), "example-mobile"),
                (app + "-different", "home"),
            ):
                ops = ds.distill([candidate], origin_session_id="sess-cwd-1", cwd=cwd)
                check("one op emitted", len(ops) == 1)
                check(f"routed to {expected}, respecting configured root boundaries",
                      len(ops) == 1 and ops[0]["target_folder"] == expected)


def test_unknown_cwd_falls_back_to_home_not_kit():
    """A router that returns the same folder for every cwd is not a router.
    An unrecognised cwd (matches no PROJECT_ROOTS entry) must fall back to
    "home" -- never "atlas-agent-kit" and never a random project."""
    print("\ntest_unknown_cwd_falls_back_to_home_not_kit")
    ds = _import()
    ds.recall_detailed_v2 = lambda query, k=5: []
    ops = ds.distill([{
        "type": "project",
        "description": "Some project memory with no locatable project root",
        "body": "Body text with no home.",
    }], origin_session_id="sess-cwd-2", cwd="/tmp")
    check("one op emitted", len(ops) == 1)
    check("unrecognised cwd routes to home, not atlas-agent-kit",
          ops[0]["target_folder"] == "home")


def test_explicit_target_folder_still_wins_over_cwd_inference():
    """Regression guard: an explicit target_folder on the candidate must
    still win over cwd-based inference (pre-existing behaviour at the
    distill() call site, line ~301) -- the new inference path must not
    override an author's explicit choice."""
    print("\ntest_explicit_target_folder_still_wins_over_cwd_inference")
    ds = _import()
    ds.recall_detailed_v2 = lambda query, k=5: []
    app_cwd = os.path.expanduser("~/Documents/Code/example-app")
    ops = ds.distill([{
        "type": "project",
        "description": "Explicitly routed elsewhere despite cwd",
        "body": "Body text.",
        "target_folder": "example-monorepo",
    }], origin_session_id="sess-cwd-3", cwd=app_cwd)
    check("one op emitted", len(ops) == 1)
    check("explicit target_folder wins over cwd inference",
          ops[0]["target_folder"] == "example-monorepo")


def test_update_keeps_existing_memorys_folder_not_cwd_or_type():
    """An UPDATE must never relocate a memory across folders. The existing
    memory's own folder (matched_memory.project) wins, even when the
    candidate's type would route elsewhere and cwd points at a different
    project entirely."""
    print("\ntest_update_keeps_existing_memorys_folder_not_cwd_or_type")
    ds = _import()
    with tempfile.TemporaryDirectory() as tmp:
        seed_path = _seed_memory_file(
            tmp, "project-example-app-insurance-expiry-rollout",
            "insurance-expiry rollout status", "project",
            "Driver and owner insurance-expiry fields shipped to staging.",
        )
        # The existing memory lives in "example-app" (per its indexed metadata),
        # even though this candidate is typed "feedback" (routes to "home"
        # by default) and cwd points at atlas-agent-kit, not example-app.
        ds.recall_detailed_v2 = lambda query, k=5: [
            {"name": "project-example-app-insurance-expiry-rollout",
             "description": "insurance-expiry rollout status",
             "project": "example-app", "path": seed_path, "distance": 0.02},
        ]
        kit_cwd = _ATLAS_HOME
        ops = ds.distill([{
            "type": "feedback",
            "description": "Insurance-expiry rollout is now complete",
            "body": "Both fields are live in production as of this session.",
            "updates": "project-example-app-insurance-expiry-rollout",
        }], origin_session_id="sess-cwd-4", cwd=kit_cwd)
        check("one op emitted", len(ops) == 1)
        check("op is UPDATE", ops[0]["op"] == "UPDATE")
        check("target_folder stays example-app (the existing memory's own folder), "
              "not home (feedback default) or atlas-agent-kit (cwd)",
              ops[0]["target_folder"] == "example-app")


def test_project_root_map_keys_are_in_default_folders():
    """Guard against PROJECT_ROOTS drifting out of sync with
    apply_distill.py's _DEFAULT_FOLDERS -- every folder key this map can
    ever emit must be a real, applier-recognised key. Same pattern as
    test_apply_distill.py's test_route_ts_target_folders_match_default_folders:
    a comment asking two humans to keep two lists in sync is not a
    mechanism, a test is."""
    print("\ntest_project_root_map_keys_are_in_default_folders")
    ds = _import()
    sys.modules.pop("apply_distill", None)
    import apply_distill
    known_keys = set(apply_distill._DEFAULT_FOLDERS)
    map_keys = set(ds.PROJECT_ROOTS.values())
    check(f"every PROJECT_ROOTS value is a real _DEFAULT_FOLDERS key "
          f"(unknown={sorted(map_keys - known_keys)})",
          map_keys <= known_keys)


def test_batch_slug_collision_gets_suffixed():
    """F2 (Athena gate, still holds post-t-341): two novel candidates that
    both clean to the same fallback slug must get DISTINCT names within the
    batch, so apply_add's body-blind same-session idempotency
    (name+target_folder+originSessionId) never silently drops the second body."""
    print("\ntest_batch_slug_collision_gets_suffixed")
    ds = _import()
    ds.recall_detailed_v2 = lambda query, k=5: []  # both fully novel
    ops = ds.distill([
        {"type": "reference", "description": "???", "body": "First distinct body."},
        {"type": "reference", "description": "???", "body": "Second distinct body."},
        {"type": "reference", "description": "???", "body": "Third distinct body."},
    ], origin_session_id="sess-f2")
    check("three ops emitted", len(ops) == 3)
    names = [op["name"] for op in ops]
    check("all names are unique", len(set(names)) == 3)
    check("all ops are ADD", all(op["op"] == "ADD" for op in ops))
    bodies = [op["body"] for op in ops]
    check("all three distinct bodies survive",
          bodies == ["First distinct body.", "Second distinct body.", "Third distinct body."])
    check("first keeps the base slug", names[0] == ds.clean_slug("???"))
    check("second gets a numeric suffix", names[1] == f"{ds.clean_slug('???')}-2")
    check("third gets a numeric suffix", names[2] == f"{ds.clean_slug('???')}-3")


def test_novel_candidate_becomes_add_verbatim():
    """Novel candidate (no near match, no `updates`) -> ADD, clean kebab
    slug, body verbatim (defects 1+3+4)."""
    print("\ntest_novel_candidate_becomes_add_verbatim")
    ds = _import()
    ds.recall_detailed_v2 = lambda query, k=5: [{
        "name": "unrelated-memory", "description": "something else",
        "project": "home", "path": "/nonexistent", "distance": 0.83,
    }]
    body = ("**Why:** A brand-new lesson never seen in canon.\n"
            "**How to apply:** Do the new thing, every time. See [[some-related-memory]].")
    ops = ds.distill([{
        "name": "5. **Strict MCP Config**",   # dirty: list number + bold (defect 3)
        "type": "feedback",
        "description": "A brand-new lesson about strict MCP config",
        "body": body,
    }], origin_session_id="sess-t3")
    check("one op emitted (no lesson dropped)", len(ops) == 1)
    op = ops[0]
    check("op is ADD", op["op"] == "ADD")
    check("body passed through VERBATIM", op["body"] == body)
    check("body is not empty", op["body"] != "")
    check("name is clean kebab slug", op["name"] == "strict-mcp-config")
    check("no digit-prefix cruft", not op["name"][0].isdigit())
    check("no underscore cruft", "__" not in op["name"] and "_" not in op["name"])
    check("matched_memory carries the far advisory match (not a control input)",
          (op["matched_memory"] or {}).get("name") == "unrelated-memory")
    check("type honored from candidate", op["type"] == "feedback")
    check("target_folder routed by type", op["target_folder"] == "home")
    check("originSessionId stamped", op["originSessionId"] == "sess-t3")
    check("op shape matches apply_distill contract", set(op.keys()) == REQUIRED_OP_KEYS)


def test_empty_body_is_skipped_with_stderr():
    """Empty-body candidate -> hard error to stderr, NOT an emitted op (defect 1)."""
    print("\ntest_empty_body_is_skipped_with_stderr")
    ds = _import()
    ds.recall_detailed_v2 = lambda query, k=5: []
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        ops = ds.distill([
            {"name": "good-one", "type": "reference",
             "description": "a fine candidate", "body": "Real body text."},
            {"name": "empty-one", "type": "reference",
             "description": "arrives with no body", "body": ""},
            {"name": "blank-one", "type": "reference",
             "description": "arrives whitespace-only", "body": "   \n  "},
        ], origin_session_id="sess-t4")
    check("only the non-empty candidate emitted", len(ops) == 1)
    check("surviving op is the good one", ops[0]["name"] == "good-one")
    stderr_text = err.getvalue()
    check("stderr warns about empty body", "empty body" in stderr_text.lower())
    check("stderr names both skipped candidates",
          "empty-one" in stderr_text and "blank-one" in stderr_text)


def test_recall_failure_falls_to_add():
    """recall_detailed_v2 raising (no index) -> graceful ADD, not a crash.
    An `updates`-carrying candidate under the same outage is also a hard
    error (can't resolve a target without recall), never a silent ADD."""
    print("\ntest_recall_failure_falls_to_add")
    ds = _import()

    def boom(query, k=5):
        raise RuntimeError("empty atlas_memory_v2 index")

    ds.recall_detailed_v2 = boom
    ops = ds.distill([{
        "name": "survives-outage", "type": "reference",
        "description": "candidate during index outage", "body": "Body survives.",
    }], origin_session_id="sess-t5")
    check("op emitted despite recall failure", len(ops) == 1)
    check("degrades to ADD", ops[0]["op"] == "ADD")
    check("distance null on degraded path", ops[0]["distance"] is None)
    check("matched_memory null on degraded path", ops[0]["matched_memory"] is None)

    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        update_ops = ds.distill([{
            "name": "wants-an-update", "type": "reference",
            "description": "candidate during index outage", "body": "Body survives.",
            "updates": "some-existing-memory",
        }], origin_session_id="sess-t5b")
    check("an `updates` candidate during an outage is a hard error, not silently ADD",
          len(update_ops) == 0)
    check("stderr explains the update target could not be resolved",
          "not found" in err.getvalue().lower())


def test_missing_fields_are_derived():
    """Missing name -> slug from description; missing/invalid type -> heuristic;
    target_folder override honored."""
    print("\ntest_missing_fields_are_derived")
    ds = _import()
    ds.recall_detailed_v2 = lambda query, k=5: []
    ops = ds.distill([
        {"description": "Always check the lesson pattern first",
         "body": "A rule-shaped body: never skip the pattern check."},
        {"name": "atlas-agent-kit-build-state", "type": "not-a-real-type",
         "description": "project status snapshot for atlas-agent-kit planning progress",
         "body": "Project state body.", "target_folder": "atlas-agent-kit"},
    ], origin_session_id="sess-t6")
    check("two ops emitted", len(ops) == 2)
    check("name generated from description",
          ops[0]["name"] == "always-check-the-lesson-pattern-first")
    check("invalid type falls back to classify_type heuristic",
          ops[1]["type"] in ("feedback", "project", "user", "reference"))
    check("target_folder override honored", ops[1]["target_folder"] == "atlas-agent-kit")


def test_slug_cleaning_edge_cases():
    print("\ntest_slug_cleaning_edge_cases")
    ds = _import()
    cases = [
        ("5__strict-mcp-config", "strict-mcp-config"),
        ("- 3. **Bold Name**", "bold-name"),
        ("  Already Clean Name  ", "already-clean-name"),
        ("multiple---dashes__and__underscores", "multiple-dashes-and-underscores"),
    ]
    for raw, want in cases:
        got = ds.clean_slug(raw)
        check(f"clean_slug({raw!r}) == {want!r} (got {got!r})", got == want)


def test_cli_stdin_json_roundtrip():
    """CLI: candidates JSON on stdin, --json out, full apply_distill op shape."""
    print("\ntest_cli_stdin_json_roundtrip")
    import subprocess
    candidates = [{
        "name": "cli-novel-lesson", "type": "reference",
        "description": "zq-unmatched xylophone quantum topic",
        "body": "CLI roundtrip body, verbatim.",
    }]
    # Force deterministic recall via a stub facade injected ahead of the real one.
    with tempfile.TemporaryDirectory() as tmp:
        stub = os.path.join(tmp, "atlas_memory.py")
        with open(stub, "w", encoding="utf-8") as fh:
            fh.write("V2_DIST_THRESHOLD = 0.48\n"
                     "def recall_detailed_v2(query, k=5):\n"
                     "    raise RuntimeError('stub: no index')\n")
        env = dict(os.environ, PYTHONPATH=tmp)
        proc = subprocess.run(
            [sys.executable, os.path.join(HERE, "distill_session.py"),
             "--stdin", "--session-id", "sess-cli-1", "--json"],
            input=json.dumps(candidates), capture_output=True, text=True, env=env,
        )
        check("CLI exits 0", proc.returncode == 0)
        ops = json.loads(proc.stdout)
        check("CLI emits one op", len(ops) == 1)
        check("CLI op has FULL apply_distill shape (incl. matched_memory)",
              set(ops[0].keys()) == REQUIRED_OP_KEYS)
        check("CLI body verbatim", ops[0]["body"] == "CLI roundtrip body, verbatim.")
        check("CLI originSessionId from flag", ops[0]["originSessionId"] == "sess-cli-1")


def main():
    print("test_distill_session.py")
    test_default_is_add_even_when_a_near_match_exists()
    test_explicit_updates_field_resolves_to_target_by_exact_name()
    test_updates_field_with_no_exact_match_is_a_hard_error_not_add()
    test_project_memory_routes_by_cwd_not_hardcoded_kit()
    test_unknown_cwd_falls_back_to_home_not_kit()
    test_explicit_target_folder_still_wins_over_cwd_inference()
    test_update_keeps_existing_memorys_folder_not_cwd_or_type()
    test_project_root_map_keys_are_in_default_folders()
    test_batch_slug_collision_gets_suffixed()
    test_novel_candidate_becomes_add_verbatim()
    test_empty_body_is_skipped_with_stderr()
    test_recall_failure_falls_to_add()
    test_missing_fields_are_derived()
    test_slug_cleaning_edge_cases()
    test_cli_stdin_json_roundtrip()
    if failures:
        print(f"\n{len(failures)} FAILED: {failures}")
        sys.exit(1)
    print("\nall passed")


if __name__ == "__main__":
    main()
