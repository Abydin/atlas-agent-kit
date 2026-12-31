"""Shared memory-folder configuration for the memory layer.

One source of truth for "which memory folders exist and where do they live",
read by apply_distill.py, distill_session.py, index_memory.py and
facade/atlas_memory.py. The cockpit (cockpit/lib/memoryRoots.ts) reads the same
file, so the TypeScript and Python sides cannot drift.

Resolution order:
  1. $ATLAS_MEMORY_CONFIG, a path to a JSON file (see
     config/memory-roots.example.json)
  2. built-in defaults under $ATLAS_HOME/memory

The JSON shape:
  {
    "folders": {"home": "/abs/or/~/path", "my-project": "/abs/or/~/path"},
    "project_roots": {"/abs/path/to/my-project": "my-project"}
  }

`folders` maps a folder key to the directory that holds that folder's memory
markdown files, including the required "home" fallback. `project_roots` maps a
working directory prefix to a folder key so a memory distilled from a session in that project is filed there (longest
prefix wins). Anything that matches no project root falls back to "home".
"""
import json
import os



def _default_config():
    return {
        "folders": {
            "home": os.path.join(ATLAS_HOME, "memory", "home"),
            "kit": os.path.join(ATLAS_HOME, "memory", "kit"),
        },
        "project_roots": {ATLAS_HOME: "kit"},
    }


# Explicit shared whitespace set (Unicode White_Space, Python's extra
# separator controls, and the ECMAScript BOM). Native trim/strip disagree.
_CONFIG_WHITESPACE = ("\u0009\u000a\u000b\u000c\u000d\u001c\u001d\u001e\u001f"
                      "\u0020\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004"
                      "\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f"
                      "\u205f\u3000\ufeff")


def _is_config_string(value):
    # JSON decoders may admit an unpaired surrogate escape or an embedded NUL;
    # neither can be used portably as a filesystem path or folder key.
    return (isinstance(value, str) and bool(value.strip(_CONFIG_WHITESPACE))
            and "\x00" not in value
            and not any(0xd800 <= ord(ch) <= 0xdfff for ch in value))


def _is_supported_path(value):
    """Accept absolute POSIX and current-user tilde paths only."""
    return (_is_config_string(value) and
            (value.startswith("/") or value == "~" or value.startswith("~/")))


# Relative/named-user paths depend on launch CWD/user resolution and do not
# have portable semantics across the Python and cockpit processes.
_atlas_home = os.environ.get("ATLAS_HOME")
ATLAS_HOME = (os.path.expanduser(_atlas_home) if _is_supported_path(_atlas_home)
              else os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def _is_string_record(value):
    return isinstance(value, dict) and all(
        _is_config_string(key) and _is_config_string(item)
        for key, item in value.items()
    )


def _reject_json_constant(value):
    raise ValueError("non-JSON constant")


def load_config():
    """Return {"folders": {...}, "project_roots": {...}}. Never raises: an
    unreadable or malformed config falls back to the defaults rather than
    widening what the memory writer may touch."""
    cfg = _default_config()
    path = os.environ.get("ATLAS_MEMORY_CONFIG")
    if not _is_supported_path(path):
        return cfg
    try:
        with open(os.path.expanduser(path), encoding="utf-8") as fh:
            data = json.load(fh, parse_constant=_reject_json_constant)
    except (OSError, ValueError, RecursionError):
        return cfg
    if not isinstance(data, dict):
        return cfg
    folders = data.get("folders", cfg["folders"])
    # Match cockpit/lib/memoryRoots.ts: accept only nonempty string keys and
    # values, and retain the home fallback required by project routing.
    if (not _is_string_record(folders) or "home" not in folders
            or not all(_is_supported_path(value) for value in folders.values())):
        return cfg
    roots = data.get("project_roots", cfg["project_roots"] if "kit" in folders else {})
    if (not _is_string_record(roots) or any(key not in folders for key in roots.values())
            or not all(_is_supported_path(root) for root in roots)):
        return cfg
    return {
        "folders": folders,
        "project_roots": {os.path.expanduser(root): key for root, key in roots.items()},
    }


def memory_folders():
    return load_config()["folders"]


def project_roots():
    return load_config()["project_roots"]
