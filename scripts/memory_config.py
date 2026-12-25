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
markdown files. `project_roots` maps a working directory prefix to a folder key
so a memory distilled from a session in that project is filed there (longest
prefix wins). Anything that matches no project root falls back to "home".
"""
import json
import os

ATLAS_HOME = os.environ.get("ATLAS_HOME") or os.path.dirname(
    os.path.dirname(os.path.abspath(__file__)))


def _default_config():
    return {
        "folders": {
            "home": os.path.join(ATLAS_HOME, "memory", "home"),
            "kit": os.path.join(ATLAS_HOME, "memory", "kit"),
        },
        "project_roots": {ATLAS_HOME: "kit"},
    }


def load_config():
    """Return {"folders": {...}, "project_roots": {...}}. Never raises: an
    unreadable or malformed config falls back to the defaults rather than
    widening what the memory writer may touch."""
    cfg = _default_config()
    path = os.environ.get("ATLAS_MEMORY_CONFIG")
    if not path:
        return cfg
    try:
        with open(os.path.expanduser(path), encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return cfg
    if isinstance(data.get("folders"), dict) and data["folders"]:
        cfg["folders"] = {str(k): str(v) for k, v in data["folders"].items()}
    if isinstance(data.get("project_roots"), dict):
        cfg["project_roots"] = {
            os.path.expanduser(str(k)): str(v) for k, v in data["project_roots"].items()}
    return cfg


def memory_folders():
    return load_config()["folders"]


def project_roots():
    return load_config()["project_roots"]
