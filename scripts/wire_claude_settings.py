#!/usr/bin/env python3
"""Merge this repo's guardrail hooks into a Claude Code settings.json, and undo it.

    wire_claude_settings.py wire   --settings PATH --repo ROOT [--hooks-example FILE] [--apply]
    wire_claude_settings.py unwire --settings PATH [--apply]

Without --apply nothing is written: the unified diff of what would change is
printed. With --apply the first wiring makes a backup of the original
(PATH.atlas-agent-kit.bak) and a small manifest (PATH.atlas-agent-kit.json);
later runs never overwrite that backup. Existing keys and hooks are kept: only
hook entries whose command is not already present are added.

Each hook command is written as `[ -f 'X' ] && python3 'X' || exit 0`, so if the
repo is later moved or deleted the hook silently allows instead of failing and
blocking every tool call.

unwire restores the backup when settings.json is byte-identical to what wiring
wrote. If you changed the file since, it removes only the exact commands this
tool added (recorded in the manifest, so it works wherever the repo is now) and
keeps your edits. It never touches any other file.

Manual revert, if this repo is gone: copy PATH.atlas-agent-kit.bak over PATH
(or delete PATH if no .bak exists because wiring created it), then delete
PATH.atlas-agent-kit.json.
"""
import argparse
import difflib
import hashlib
import json
import os
import shlex
import shutil
import sys
import tempfile

SUFFIX_BAK = ".atlas-agent-kit.bak"
SUFFIX_MANIFEST = ".atlas-agent-kit.json"
PLACEHOLDER = "/path/to/atlas-agent-kit"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_settings(path):
    """(dict, raw bytes or None). Missing file is an empty dict; bad JSON raises SystemExit."""
    if not os.path.exists(path):
        return {}, None
    if os.path.islink(path):
        sys.exit(f"refusing: {path} is a symlink")
    raw = open(path, "rb").read()
    if not raw.strip():
        return {}, raw
    try:
        data = json.loads(raw)
    except ValueError as e:
        sys.exit(f"refusing: {path} is not valid JSON ({e}); fix it first")
    if not isinstance(data, dict):
        sys.exit(f"refusing: {path} is not a JSON object")
    return data, raw


def render(data):
    return (json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode()


def example_hooks(example_path, repo):
    """Hooks block from the example file with the placeholder replaced by real, quoted paths."""
    raw = json.load(open(example_path))["hooks"]
    out = {}
    for event, groups in raw.items():
        out[event] = []
        for g in groups:
            hooks = []
            for h in g.get("hooks", []):
                cmd = h.get("command", "")
                if PLACEHOLDER in cmd:
                    head, _, rest = cmd.partition(PLACEHOLDER)
                    script = shlex.quote(repo + rest)
                    cmd = f"[ -f {script} ] && {head}{script} || exit 0"
                hooks.append({**h, "command": cmd})
            out[event].append({**{k: v for k, v in g.items() if k != "hooks"}, "hooks": hooks})
    return out


def merge(settings, ours):
    """Add our hook entries that are not already present.

    Returns (new settings, list of the commands that were added).
    """
    new = json.loads(json.dumps(settings))
    hooks = new.setdefault("hooks", {})
    if not isinstance(hooks, dict):
        sys.exit("refusing: settings 'hooks' is not an object")
    added = []
    for event, groups in ours.items():
        existing = hooks.setdefault(event, [])
        have = {h.get("command") for g in existing for h in g.get("hooks", [])}
        for g in groups:
            missing = [h for h in g["hooks"] if h["command"] not in have]
            if not missing:
                continue
            # reuse a group with the same matcher so hooks stay together
            target = next((e for e in existing if e.get("matcher") == g.get("matcher")), None)
            if target is None:
                existing.append({**{k: v for k, v in g.items() if k != "hooks"}, "hooks": missing})
            else:
                target.setdefault("hooks", []).extend(missing)
            added.extend(h["command"] for h in missing)
    return new, added


def strip_commands(settings, commands):
    """Remove hook entries whose command is exactly one of `commands`."""
    commands = set(commands)
    new = json.loads(json.dumps(settings))
    removed = 0
    hooks = new.get("hooks")
    if isinstance(hooks, dict):
        for event in list(hooks):
            groups = []
            for g in hooks[event]:
                keep = [h for h in g.get("hooks", []) if h.get("command") not in commands]
                removed += len(g.get("hooks", [])) - len(keep)
                if keep:
                    groups.append({**g, "hooks": keep})
            if groups:
                hooks[event] = groups
            else:
                del hooks[event]
        if not hooks:
            del new["hooks"]
    return new, removed


def atomic_write(path, data, mode):
    d = os.path.dirname(path) or "."
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".tmp-atlas-")
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def show_diff(path, old_raw, new_raw):
    a = (old_raw or b"").decode().splitlines(keepends=True)
    b = new_raw.decode().splitlines(keepends=True)
    sys.stdout.writelines(difflib.unified_diff(a, b, f"{path} (current)", f"{path} (after)"))


def cmd_wire(a):
    repo = os.path.abspath(a.repo)
    example = a.hooks_example or os.path.join(repo, "config", "claude-hooks.example.json")
    settings, raw = read_settings(a.settings)
    new, added_cmds = merge(settings, example_hooks(example, repo))
    added = len(added_cmds)
    if not added:
        print("already wired: nothing to change")
        return 0
    new_raw = render(new)
    show_diff(a.settings, raw, new_raw)
    if not a.apply:
        print(f"\n(dry run) {added} hook entr{'y' if added == 1 else 'ies'} would be added")
        return 0
    manifest_path = a.settings + SUFFIX_MANIFEST
    bak = a.settings + SUFFIX_BAK
    if not os.path.exists(manifest_path):
        existed = raw is not None
        if existed:
            shutil.copy2(a.settings, bak)
        meta = {"existed": existed, "backup": bak if existed else None, "repo": repo, "added_commands": []}
    else:
        meta = json.load(open(manifest_path))
    meta["added_commands"] = sorted(set(meta.get("added_commands", [])) | set(added_cmds))
    mode = os.stat(a.settings).st_mode & 0o777 if raw is not None else 0o600
    atomic_write(a.settings, new_raw, mode)
    meta["written_sha256"] = sha(new_raw)
    atomic_write(manifest_path, (json.dumps(meta, indent=2) + "\n").encode(), 0o600)
    print(f"wired: {added} hook entr{'y' if added == 1 else 'ies'} added to {a.settings}")
    if meta["backup"]:
        print(f"backup of the original: {meta['backup']}")
    return 0


def cmd_unwire(a):
    manifest_path = a.settings + SUFFIX_MANIFEST
    if not os.path.exists(manifest_path):
        print("nothing to undo: no wiring manifest found")
        return 0
    meta = json.load(open(manifest_path))
    settings, raw = read_settings(a.settings)
    untouched = raw is not None and sha(raw) == meta.get("written_sha256")
    if untouched and meta.get("existed") and meta.get("backup") and os.path.exists(meta["backup"]):
        new_raw = open(meta["backup"], "rb").read()
        plan = "restore the original from the backup"
    elif untouched and not meta.get("existed"):
        new_raw = None
        plan = "remove the settings file this tool created"
    else:
        new, removed = strip_commands(settings, meta.get("added_commands", []))
        new_raw = render(new)
        plan = f"remove the {removed} entries this tool added and keep your later edits"
        if not removed:
            # keep the manifest and the backup: nothing was changed, so nothing is lost
            print("nothing to remove: no entries of ours found (manifest and backup kept)")
            return 0
    print(f"unwire plan: {plan}")
    if new_raw is not None:
        show_diff(a.settings, raw, new_raw)
    if not a.apply:
        print("\n(dry run) nothing written")
        return 0
    if new_raw is None:
        os.unlink(a.settings)
    else:
        mode = os.stat(a.settings).st_mode & 0o777 if raw is not None else 0o600
        atomic_write(a.settings, new_raw, mode)
    os.unlink(manifest_path)
    print("unwired. The backup file (if any) is left in place for you to delete.")
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    w = sub.add_parser("wire")
    w.add_argument("--settings", required=True)
    w.add_argument("--repo", required=True)
    w.add_argument("--hooks-example")
    w.add_argument("--apply", action="store_true")
    u = sub.add_parser("unwire")
    u.add_argument("--settings", required=True)
    u.add_argument("--apply", action="store_true")
    a = ap.parse_args(argv)
    return cmd_wire(a) if a.cmd == "wire" else cmd_unwire(a)


if __name__ == "__main__":
    sys.exit(main())
