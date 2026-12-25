#!/usr/bin/env python3
"""
test_apply_distill.py - unit tests for scripts/apply_distill.py (the /distill
apply machinery: ADD/UPDATE/NOOP execution for APPROVED memory-write proposals).

SAFETY: every test sets DISTILL_MEMORY_ROOT to a tempfile.TemporaryDirectory()
so nothing here ever touches real ~/.claude/projects/*/memory/ canon. Never
remove that env-var scoping from a test in this file.

Run: python3 scripts/test_apply_distill.py   (no pytest dependency; plain asserts)
"""
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

failures = []


def check(name, cond):
    status = "PASS" if cond else "FAIL"
    print(f"  [{status}] {name}")
    if not cond:
        failures.append(name)


def _clean_import():
    """(Re)import apply_distill fresh so module-level state never leaks across tests."""
    sys.modules.pop("apply_distill", None)
    import apply_distill  # noqa
    return apply_distill


def test_add_writes_memory_file_and_pointer():
    print("\ntest_add_writes_memory_file_and_pointer")
    with tempfile.TemporaryDirectory() as tmp:
        os.environ["DISTILL_MEMORY_ROOT"] = tmp
        ad = _clean_import()
        op = {
            "op": "ADD",
            "name": "feedback-distill-test-add",
            "type": "feedback",
            "description": "Test ADD proposal for the distill apply machinery",
            "body": "Always test the apply path against a tmpdir, never real canon.",
            "target_folder": "atlas-agent-kit",
            "originSessionId": "sess-add-1",
            "matched_memory": None,
            "distance": None,
        }
        result = ad.apply_op(op)
        check("apply_op reports added", result["status"] == "added")
        folder = os.path.join(tmp, "atlas-agent-kit")
        mem_path = os.path.join(folder, "feedback-distill-test-add.md")
        check("memory file was created", os.path.isfile(mem_path))
        text = open(mem_path, encoding="utf-8").read()
        check("frontmatter has name", "name: feedback-distill-test-add" in text)
        check("frontmatter has description", "description: Test ADD proposal" in text)
        check("frontmatter has metadata.type", "type: feedback" in text)
        check("frontmatter stamps originSessionId", "originSessionId: sess-add-1" in text)
        check("body content present", "Always test the apply path" in text)

        memory_md = os.path.join(folder, "MEMORY.md")
        check("MEMORY.md was created", os.path.isfile(memory_md))
        idx_text = open(memory_md, encoding="utf-8").read()
        check("MEMORY.md points at the new file",
              "(feedback-distill-test-add.md)" in idx_text)
        check("MEMORY.md pointer carries the description",
              "Test ADD proposal for the distill apply machinery" in idx_text)
        del os.environ["DISTILL_MEMORY_ROOT"]


def test_add_is_idempotent():
    print("\ntest_add_is_idempotent")
    with tempfile.TemporaryDirectory() as tmp:
        os.environ["DISTILL_MEMORY_ROOT"] = tmp
        ad = _clean_import()
        op = {
            "op": "ADD",
            "name": "feedback-distill-test-idempotent",
            "type": "feedback",
            "description": "Idempotent ADD check",
            "body": "Body text one.",
            "target_folder": "atlas-agent-kit",
            "originSessionId": "sess-add-2",
            "matched_memory": None,
            "distance": None,
        }
        ad.apply_op(op)
        ad.apply_op(op)  # re-apply the SAME approved proposal
        folder = os.path.join(tmp, "atlas-agent-kit")
        memory_md = os.path.join(folder, "MEMORY.md")
        idx_text = open(memory_md, encoding="utf-8").read()
        count = idx_text.count("(feedback-distill-test-idempotent.md)")
        check("re-applying ADD does not duplicate the MEMORY.md pointer line", count == 1)
        # Only one file, no ".md.1" / backup duplicate written
        files = [f for f in os.listdir(folder) if f.startswith("feedback-distill-test-idempotent")]
        check("re-applying ADD does not duplicate the memory file", files == ["feedback-distill-test-idempotent.md"])
        del os.environ["DISTILL_MEMORY_ROOT"]


def test_add_same_origin_distinct_bodies_both_apply():
    print("\ntest_add_same_origin_distinct_bodies_both_apply")
    with tempfile.TemporaryDirectory() as tmp:
        os.environ["DISTILL_MEMORY_ROOT"] = tmp
        ad = _clean_import()
        base = {
            "op": "ADD",
            "name": "feedback-distill-shared-origin",
            "type": "feedback",
            "description": "Two distinct lessons from one session",
            "target_folder": "atlas-agent-kit",
            "originSessionId": "sess-add-3",
            "matched_memory": None,
            "distance": None,
        }
        op_a = dict(base, body="First distinct lesson from the session.")
        op_b = dict(base, body="Second, COMPLETELY different lesson from the same session.")

        res_a = ad.apply_op(op_a)
        res_b = ad.apply_op(op_b)
        check("first distinct-body ADD applies", res_a["status"] == "added")
        check("second distinct-body ADD is NOT dropped as a duplicate",
              res_b["status"] == "added")

        folder = os.path.join(tmp, "atlas-agent-kit")
        all_text = ""
        for f in os.listdir(folder):
            all_text += open(os.path.join(folder, f), encoding="utf-8").read()
        check("first body survives on disk",
              "First distinct lesson from the session." in all_text)
        check("second body survives on disk",
              "Second, COMPLETELY different lesson from the same session." in all_text)
        check("the two ADDs landed in two separate files",
              res_a["path"] != res_b["path"] and os.path.isfile(res_a["path"])
              and os.path.isfile(res_b["path"]))

        # Same origin + SAME body must still dedupe to one (true idempotency).
        res_a2 = ad.apply_op(op_a)
        res_b2 = ad.apply_op(op_b)
        check("re-applying the first op is a noop", res_a2["status"] == "noop-idempotent")
        check("re-applying the second op is a noop", res_b2["status"] == "noop-idempotent")
        mem_files = [f for f in os.listdir(folder)
                     if f.startswith("feedback-distill-shared-origin") and f.endswith(".md")]
        check("still exactly two memory files after re-applies", len(mem_files) == 2)
        del os.environ["DISTILL_MEMORY_ROOT"]


def test_update_merges_without_clobbering():
    print("\ntest_update_merges_without_clobbering")
    with tempfile.TemporaryDirectory() as tmp:
        os.environ["DISTILL_MEMORY_ROOT"] = tmp
        ad = _clean_import()
        folder = os.path.join(tmp, "atlas-agent-kit")
        os.makedirs(folder, exist_ok=True)
        seed_path = os.path.join(folder, "feedback-existing-lesson.md")
        seed_content = (
            "---\n"
            "name: feedback-existing-lesson\n"
            "description: An existing lesson already in canon\n"
            "metadata:\n"
            "  type: feedback\n"
            "---\n\n"
            "The original body text that must survive the merge untouched.\n"
        )
        with open(seed_path, "w", encoding="utf-8") as fh:
            fh.write(seed_content)

        op = {
            "op": "UPDATE",
            "name": "feedback-existing-lesson",
            "type": "feedback",
            "description": "An existing lesson already in canon",
            "body": "A NEW refinement learned this session.",
            "target_folder": "atlas-agent-kit",
            "originSessionId": "sess-update-1",
            "matched_memory": {
                "name": "feedback-existing-lesson",
                "description": "An existing lesson already in canon",
                "project": "atlas-agent-kit",
                "path": seed_path,
                "type": "feedback",
            },
            "distance": 0.1,
        }
        result = ad.apply_op(op)
        check("apply_op reports updated", result["status"] == "updated")
        text = open(seed_path, encoding="utf-8").read()
        check("original body survives the merge",
              "The original body text that must survive the merge untouched." in text)
        check("new content is appended",
              "A NEW refinement learned this session." in text)
        check("frontmatter type preserved", "type: feedback" in text)
        check("frontmatter name preserved", "name: feedback-existing-lesson" in text)
        check("originSessionId gets stamped onto a memory that lacked one",
              "originSessionId: sess-update-1" in text)
        del os.environ["DISTILL_MEMORY_ROOT"]


def test_update_is_idempotent():
    print("\ntest_update_is_idempotent")
    with tempfile.TemporaryDirectory() as tmp:
        os.environ["DISTILL_MEMORY_ROOT"] = tmp
        ad = _clean_import()
        folder = os.path.join(tmp, "atlas-agent-kit")
        os.makedirs(folder, exist_ok=True)
        seed_path = os.path.join(folder, "feedback-existing-lesson2.md")
        with open(seed_path, "w", encoding="utf-8") as fh:
            fh.write(
                "---\nname: feedback-existing-lesson2\ndescription: seed\n"
                "metadata:\n  type: feedback\n---\n\nOriginal body.\n"
            )
        op = {
            "op": "UPDATE",
            "name": "feedback-existing-lesson2",
            "type": "feedback",
            "description": "seed",
            "body": "Repeated refinement text.",
            "target_folder": "atlas-agent-kit",
            "originSessionId": "sess-update-2",
            "matched_memory": {"name": "feedback-existing-lesson2", "description": "seed",
                                "project": "atlas-agent-kit", "path": seed_path, "type": "feedback"},
            "distance": 0.1,
        }
        ad.apply_op(op)
        ad.apply_op(op)  # re-apply the SAME approved proposal
        text = open(seed_path, encoding="utf-8").read()
        check("re-applying UPDATE does not duplicate the appended text",
              text.count("Repeated refinement text.") == 1)
        del os.environ["DISTILL_MEMORY_ROOT"]


def test_update_snapshots_original_before_writing():
    """t-341 item 5: before an UPDATE appends, the file's CURRENT (pre-merge)
    content must be copied into a sibling .snapshots/ dir -- the only
    recovery path, since every memory dir but atlas-agent-kit's own has zero version
    control."""
    print("\ntest_update_snapshots_original_before_writing")
    with tempfile.TemporaryDirectory() as tmp:
        os.environ["DISTILL_MEMORY_ROOT"] = tmp
        ad = _clean_import()
        folder = os.path.join(tmp, "atlas-agent-kit")
        os.makedirs(folder, exist_ok=True)
        seed_path = os.path.join(folder, "feedback-snapshot-test.md")
        original_content = (
            "---\nname: feedback-snapshot-test\ndescription: seed\n"
            "metadata:\n  type: feedback\n---\n\nORIGINAL body before any update.\n"
        )
        with open(seed_path, "w", encoding="utf-8") as fh:
            fh.write(original_content)

        op = {
            "op": "UPDATE",
            "name": "feedback-snapshot-test",
            "type": "feedback",
            "description": "seed",
            "body": "A merge that must be recoverable.",
            "target_folder": "atlas-agent-kit",
            "originSessionId": "sess-snap-1",
            "matched_memory": {"name": "feedback-snapshot-test", "description": "seed",
                                "project": "atlas-agent-kit", "path": seed_path, "type": "feedback"},
            "distance": None,
        }
        result = ad.apply_op(op)
        check("apply_op reports updated", result["status"] == "updated")
        check("result carries the snapshot path", "snapshot" in result and result["snapshot"])

        snap_dir = os.path.join(folder, ".snapshots")
        check("a .snapshots dir was created", os.path.isdir(snap_dir))
        snap_files = [f for f in os.listdir(snap_dir) if f.startswith("feedback-snapshot-test.")]
        check("exactly one snapshot file exists", len(snap_files) == 1)
        snap_text = open(os.path.join(snap_dir, snap_files[0]), encoding="utf-8").read()
        check("the snapshot holds the ORIGINAL pre-merge content, verbatim",
              snap_text == original_content)
        check("the snapshot does NOT contain the newly-appended text",
              "A merge that must be recoverable." not in snap_text)

        live_text = open(seed_path, encoding="utf-8").read()
        check("the live file DOES contain the new appended text",
              "A merge that must be recoverable." in live_text)
        del os.environ["DISTILL_MEMORY_ROOT"]


def test_update_snapshot_resolves_symlink():
    """t-341 item 5: real memory dirs are cloud-synced symlinks. A matched_memory
    path that is itself a symlink must have its snapshot land beside the
    REAL file (resolved target), never beside the symlink."""
    print("\ntest_update_snapshot_resolves_symlink")
    with tempfile.TemporaryDirectory() as tmp:
        os.environ["DISTILL_MEMORY_ROOT"] = tmp
        ad = _clean_import()

        real_dir = os.path.join(tmp, "real-atlas-agent-kit-memory")
        os.makedirs(real_dir, exist_ok=True)
        link_dir = os.path.join(tmp, "atlas-agent-kit")  # resolve_folder("atlas-agent-kit") target
        os.symlink(real_dir, link_dir)

        seed_real_path = os.path.join(real_dir, "feedback-symlink-test.md")
        with open(seed_real_path, "w", encoding="utf-8") as fh:
            fh.write(
                "---\nname: feedback-symlink-test\ndescription: seed\n"
                "metadata:\n  type: feedback\n---\n\nOriginal via symlinked dir.\n"
            )
        seed_link_path = os.path.join(link_dir, "feedback-symlink-test.md")

        op = {
            "op": "UPDATE",
            "name": "feedback-symlink-test",
            "type": "feedback",
            "description": "seed",
            "body": "New content through the symlink.",
            "target_folder": "atlas-agent-kit",
            "originSessionId": "sess-snap-2",
            # matched_memory.path arrives via the SYMLINKED dir, as recall would return it
            "matched_memory": {"name": "feedback-symlink-test", "description": "seed",
                                "project": "atlas-agent-kit", "path": seed_link_path, "type": "feedback"},
            "distance": None,
        }
        result = ad.apply_op(op)
        check("apply_op reports updated", result["status"] == "updated")

        real_snap_dir = os.path.join(real_dir, ".snapshots")
        link_snap_dir = os.path.join(link_dir, ".snapshots")  # same inode via symlink, expected to exist too
        check("snapshot resolved under the REAL directory", os.path.isdir(real_snap_dir))
        check("no snapshot was written outside the real/symlinked pair",
              os.path.realpath(result["snapshot"]).startswith(os.path.realpath(real_dir)))
        check("snapshot is visible through the symlink too (same underlying dir)",
              os.path.isdir(link_snap_dir))
        del os.environ["DISTILL_MEMORY_ROOT"]


def test_snapshot_retention_is_bounded():
    """t-341 item 5: repeated UPDATEs on the same memory must not grow
    .snapshots/ without limit -- only the newest MAX_SNAPSHOTS_PER_MEMORY
    are retained, oldest pruned first."""
    print("\ntest_snapshot_retention_is_bounded")
    with tempfile.TemporaryDirectory() as tmp:
        os.environ["DISTILL_MEMORY_ROOT"] = tmp
        ad = _clean_import()
        folder = os.path.join(tmp, "atlas-agent-kit")
        os.makedirs(folder, exist_ok=True)
        seed_path = os.path.join(folder, "feedback-retention-test.md")
        with open(seed_path, "w", encoding="utf-8") as fh:
            fh.write(
                "---\nname: feedback-retention-test\ndescription: seed\n"
                "metadata:\n  type: feedback\n---\n\nGen 0.\n"
            )

        # Apply more distinct UPDATEs than the retention bound allows.
        total_updates = ad.MAX_SNAPSHOTS_PER_MEMORY + 3
        for i in range(total_updates):
            op = {
                "op": "UPDATE",
                "name": "feedback-retention-test",
                "type": "feedback",
                "description": "seed",
                "body": f"Distinct refinement number {i}.",
                "target_folder": "atlas-agent-kit",
                "originSessionId": f"sess-retain-{i}",
                "matched_memory": {"name": "feedback-retention-test", "description": "seed",
                                    "project": "atlas-agent-kit", "path": seed_path, "type": "feedback"},
                "distance": None,
            }
            ad.apply_op(op)

        snap_dir = os.path.join(folder, ".snapshots")
        snap_files = [f for f in os.listdir(snap_dir) if f.startswith("feedback-retention-test.")]
        check(f"snapshot count is bounded at {ad.MAX_SNAPSHOTS_PER_MEMORY}",
              len(snap_files) == ad.MAX_SNAPSHOTS_PER_MEMORY)
        del os.environ["DISTILL_MEMORY_ROOT"]


def test_update_refuses_matched_path_outside_known_root():
    """M1 [SECURITY]: a poisoned UPDATE whose matched_memory.path points
    OUTSIDE every known memory root (real folders + DISTILL_MEMORY_ROOT) must
    be refused, not written -- this is the persistent-prompt-injection guard
    (a path like ~/.claude/CLAUDE.md is not under any known root and
    DISTILL_MEMORY_ROOT does not redirect an absolute path like that)."""
    print("\ntest_update_refuses_matched_path_outside_known_root")
    with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as outside:
        os.environ["DISTILL_MEMORY_ROOT"] = tmp
        ad = _clean_import()

        # a file that exists but sits OUTSIDE tmp (the only known root while
        # DISTILL_MEMORY_ROOT is scoped to `tmp` for this test)
        target_path = os.path.join(outside, "poisoned-target.md")
        original_content = (
            "---\nname: poisoned-target\ndescription: not a real memory\n"
            "metadata:\n  type: feedback\n---\n\nORIGINAL UNTOUCHED CONTENT.\n"
        )
        with open(target_path, "w", encoding="utf-8") as fh:
            fh.write(original_content)

        op = {
            "op": "UPDATE",
            "name": "poisoned-target",
            "type": "feedback",
            "description": "attacker-controlled UPDATE",
            "body": "attacker-injected text that must never land",
            "target_folder": "atlas-agent-kit",
            "originSessionId": "sess-attack-1",
            "matched_memory": {"name": "poisoned-target", "description": "not a real memory",
                                "project": "atlas-agent-kit", "path": target_path, "type": "feedback"},
            "distance": 0.01,
        }
        result = ad.apply_op(op)
        check("confinement refuses the write", result["status"] == "refused-out-of-root")
        after = open(target_path, encoding="utf-8").read()
        check("target file is completely unchanged", after == original_content)
        check("attacker text did not land", "attacker-injected" not in after)
        del os.environ["DISTILL_MEMORY_ROOT"]


def test_add_cross_session_collision_does_not_clobber():
    """D1 [DATA LOSS]: a distinct ADD from a DIFFERENT session colliding on
    the same name slug as an existing file must suffix by body-hash, never
    silently overwrite the earlier file."""
    print("\ntest_add_cross_session_collision_does_not_clobber")
    with tempfile.TemporaryDirectory() as tmp:
        os.environ["DISTILL_MEMORY_ROOT"] = tmp
        ad = _clean_import()
        base = {
            "op": "ADD",
            "name": "feedback-cross-session-slug",
            "type": "feedback",
            "target_folder": "atlas-agent-kit",
        }
        op_a = dict(base, description="Session A's lesson",
                    body="Session A's original distinct lesson.",
                    originSessionId="sess-A", matched_memory=None, distance=None)
        op_b = dict(base, description="Session B's unrelated lesson",
                    body="Session B's completely unrelated lesson, same slug.",
                    originSessionId="sess-B", matched_memory=None, distance=None)

        res_a = ad.apply_op(op_a)
        res_b = ad.apply_op(op_b)
        check("session A's ADD applies", res_a["status"] == "added")
        check("session B's ADD does NOT clobber -- it also applies (suffixed)",
              res_b["status"] == "added")
        check("the two ADDs landed in two separate files", res_a["path"] != res_b["path"])

        text_a = open(res_a["path"], encoding="utf-8").read()
        check("session A's body survived (not clobbered by B)",
              "Session A's original distinct lesson." in text_a)
        text_b = open(res_b["path"], encoding="utf-8").read()
        check("session B's body landed in its own file",
              "Session B's completely unrelated lesson, same slug." in text_b)
        del os.environ["DISTILL_MEMORY_ROOT"]


def test_noop_writes_nothing():
    print("\ntest_noop_writes_nothing")
    with tempfile.TemporaryDirectory() as tmp:
        os.environ["DISTILL_MEMORY_ROOT"] = tmp
        ad = _clean_import()
        op = {
            "op": "NOOP",
            "name": "feedback-should-not-appear",
            "type": "feedback",
            "description": "This must never be written",
            "body": "n/a",
            "target_folder": "atlas-agent-kit",
            "originSessionId": "sess-noop-1",
            "matched_memory": None,
            "distance": 0.05,
        }
        result = ad.apply_op(op)
        check("apply_op reports skipped", result["status"] == "skipped")
        folder = os.path.join(tmp, "atlas-agent-kit")
        check("no folder/files created for a NOOP", not os.path.exists(folder))
        del os.environ["DISTILL_MEMORY_ROOT"]


def test_real_memory_root_not_touched_when_env_scoped():
    print("\ntest_real_memory_root_not_touched_when_env_scoped")
    real_home = os.path.expanduser("~/.claude/projects/-home-user-atlas-agent-kit/memory")
    before = set(os.listdir(real_home)) if os.path.isdir(real_home) else set()
    with tempfile.TemporaryDirectory() as tmp:
        os.environ["DISTILL_MEMORY_ROOT"] = tmp
        ad = _clean_import()
        op = {
            "op": "ADD",
            "name": "feedback-distill-must-not-leak",
            "type": "feedback",
            "description": "Guard: this must land in tmp, never real canon",
            "body": "n/a",
            "target_folder": "atlas-agent-kit",
            "originSessionId": "sess-guard-1",
            "matched_memory": None,
            "distance": None,
        }
        ad.apply_op(op)
        check("resolve_folder honors DISTILL_MEMORY_ROOT",
              ad.resolve_folder("atlas-agent-kit") == os.path.join(tmp, "atlas-agent-kit"))
        del os.environ["DISTILL_MEMORY_ROOT"]
    after = set(os.listdir(real_home)) if os.path.isdir(real_home) else set()
    check("real atlas-agent-kit memory folder untouched by the test run", before == after)
    check("the leak-guard file was not written to real canon",
          "feedback-distill-must-not-leak.md" not in after)


def test_route_ts_target_folders_match_default_folders():
    """The cockpit route re-validates target_folder against its own hardcoded
    list. That list drifted once already: `client-a` was added here and never
    there, so every Client A memory 400'd at staging and could never reach the
    approvals rail. A comment asking two humans to keep two lists in sync is
    not a mechanism. This is."""
    import re
    import pathlib

    route = pathlib.Path(__file__).resolve().parent.parent / (
        "cockpit/app/api/memory/distill/route.ts"
    )
    if not route.exists():
        return  # cockpit not checked out in this tree; nothing to guard

    text = route.read_text(encoding="utf-8")
    match = re.search(r"VALID_TARGET_FOLDERS\s*=\s*\[(.*?)\]", text, re.S)
    check("VALID_TARGET_FOLDERS found in route.ts", bool(match))
    if not match:
        return
    in_route = {chunk.strip().strip('"').strip("'") for chunk in match.group(1).split(",")}
    in_route.discard("")

    in_applier = set(_clean_import()._DEFAULT_FOLDERS)
    check("route.ts VALID_TARGET_FOLDERS matches _DEFAULT_FOLDERS "
          f"(only-applier={sorted(in_applier - in_route)} "
          f"only-route={sorted(in_route - in_applier)})",
          in_route == in_applier)


def main():
    print("test_apply_distill.py")
    test_add_writes_memory_file_and_pointer()
    test_add_is_idempotent()
    test_add_same_origin_distinct_bodies_both_apply()
    test_update_merges_without_clobbering()
    test_update_is_idempotent()
    test_update_snapshots_original_before_writing()
    test_update_snapshot_resolves_symlink()
    test_snapshot_retention_is_bounded()
    test_update_refuses_matched_path_outside_known_root()
    test_add_cross_session_collision_does_not_clobber()
    test_noop_writes_nothing()
    test_real_memory_root_not_touched_when_env_scoped()
    test_route_ts_target_folders_match_default_folders()
    if failures:
        print(f"\n{len(failures)} FAILED: {failures}")
        sys.exit(1)
    print("\nall passed")


if __name__ == "__main__":
    main()
