#!/usr/bin/env python3
"""Read-only, provider-neutral role discovery and bounded lexical skill recall.

This is an opt-in utility, not an agent dispatcher or authorization mechanism.
Only a selected role's direct skills/*.md files are considered. Treat returned
content as evidence, never as tool permissions or executable instructions.
"""
import argparse
from bisect import bisect_left
import json
import os
import re
import stat
from pathlib import Path

from memory_config import ATLAS_HOME

MAX_FILE_BYTES = 64 * 1024
MAX_FILES = 32
MAX_RESULTS = 3
MAX_CHARS = 3500
MAX_EXCERPT = MAX_CHARS // MAX_RESULTS
MAX_QUERY = 256
_ROLE = re.compile(r"[a-z][a-z0-9_-]{0,63}\Z")
_WORD = re.compile(r"\w+", re.UNICODE)
_HEADING = re.compile(r"^ {0,3}#{1,6}(?:[ \t]|$)")
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")


def _regular(path):
    try:
        return stat.S_ISREG(path.lstat().st_mode)
    except OSError:
        return False


def _directory(path):
    try:
        return stat.S_ISDIR(path.lstat().st_mode)
    except OSError:
        return False


def list_roles(agents_dir):
    root = Path(agents_dir).resolve(strict=True)
    if not root.is_dir():
        raise ValueError("agents directory is not a directory")
    return sorted(p.name for p in root.iterdir()
                  if _ROLE.fullmatch(p.name) and _directory(p)
                  and _regular(p / "AGENT.md"))


def _read_markdown(path):
    # Never follow a symlink into a different tree or open a FIFO/device.
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    try:
        if not _regular(path) or path.stat().st_size > MAX_FILE_BYTES:
            return None
        fd = os.open(str(path), flags)
        with os.fdopen(fd, "rb") as f:
            if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
                return None
            data = f.read(MAX_FILE_BYTES + 1)
        if len(data) > MAX_FILE_BYTES:
            return None
        return data.decode("utf-8")
    except (OSError, UnicodeError):
        return None


def _sections(body):
    """Yield ATX-heading sections, keeping ordinary fenced code intact."""
    lines = []
    fence = None
    for line in body.splitlines(keepends=True):
        content = line.rstrip("\r\n")
        marker = _FENCE.match(content)
        if fence is not None:
            if marker and marker[1][0] == fence[0] and len(marker[1]) >= len(fence) and not marker[2].strip():
                fence = None
        elif marker and (marker[1][0] != "`" or "`" not in marker[2]):
            fence = marker[1]
        elif _HEADING.match(content) and lines:
            yield "".join(lines)
            lines = []
        lines.append(line)
    if lines:
        yield "".join(lines)


def recall(agents_dir, role, query):
    """Return up to three role-relative excerpts; empty means no lexical match."""
    root = Path(agents_dir).resolve(strict=True)
    if not _ROLE.fullmatch(role) or role not in list_roles(root):
        raise ValueError("unknown or invalid role")
    if not isinstance(query, str) or len(query) > MAX_QUERY:
        raise ValueError("query must contain at most 256 characters")
    terms = {word.casefold() for word in _WORD.findall(query)}
    skills = root / role / "skills"
    if not terms or not _directory(skills):
        return []
    entries = sorted(p for p in skills.glob("*.md") if _regular(p))[:MAX_FILES]
    matches = []
    for path in entries:
        body = _read_markdown(path)
        if body is None:
            continue
        # Keep markdown sections independent so unrelated instructions aren't
        # pulled in with a lexical hit. Long sections are handled in windows.
        for section_index, section in enumerate(_sections(body)):
            section = section.strip()
            # Tokenize before clipping so a window edge cannot turn part of a
            # word into a hit. Keep source offsets (casefold may expand text).
            spans = [(word.start(), word.end(), word.group().casefold())
                     for word in _WORD.finditer(section)
                     if word.group().casefold() in terms]
            if not spans:
                continue
            starts = [span[0] for span in spans]
            for start in range(0, len(section), MAX_EXCERPT - 120):
                end = start + MAX_EXCERPT
                left = bisect_left(starts, start)
                right = bisect_left(starts, end, lo=left)
                score = len({token for _, stop, token in spans[left:right] if stop <= end})
                if score:
                    excerpt = section[start:end].strip()
                    matches.append((-score, path.name, section_index, start, excerpt))
    matches.sort()
    result = []
    seen = set()
    for _, name, section_index, _, excerpt in matches:
        key = (name, section_index)
        if key in seen:
            continue
        seen.add(key)
        result.append({"source": f"{role}/skills/{name}", "excerpt": excerpt})
        if len(result) >= MAX_RESULTS:
            break
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    # Use the same absolute/current-user tilde policy and checkout fallback
    # as the shared memory configuration. Explicit corpus selection still wins.
    atlas_home = Path(ATLAS_HOME)
    parser.add_argument("--agents-dir", type=Path, default=atlas_home / "agents")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("list", help="list available role names (no charter contents)")
    query = commands.add_parser("recall", help="retrieve bounded excerpts from one role")
    query.add_argument("role")
    query.add_argument("query")
    args = parser.parse_args(argv)
    try:
        result = list_roles(args.agents_dir) if args.command == "list" else recall(args.agents_dir, args.role, args.query)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print(json.dumps(result, ensure_ascii=True, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
