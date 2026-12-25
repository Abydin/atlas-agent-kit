#!/usr/bin/env python3
"""
skill_catalog - the owned-skill registry (data/skill-catalog.json).

The pantheon's "agents OWN skills" surface. One row per acquired skill:
named, owned, verified, revocable, with provenance and a trust score.
This is the Type-A (text-pattern) registry for v1 - no Type B (resource)
or Type C (tool/permission grant) rows ever land here.

Schema (one entry):
    id            "sk-<ts>-<rand>"
    name          human title (becomes the `### name` in learned.md)
    type          "pattern"                       (v1: ALWAYS pattern)
    agent           owner agent slug (whose learned.md it lands in)
    body          the distilled pattern text ("when X do Y because Z")
    provenance    { sourceLessonRef?: str, researchCitation?: str }
    requester     agent that hit the gap (NEVER a verifier - SoD)
    verifiers     [ { agent, verdict, distillation } ]   (>= 2, requester excluded)
    trustScore    0..1  (derived from provenance + verifier count, not self-reported)
    status        "proposed" | "active" | "revoked" | "rejected"
    applied       exact text block appended to learned.md (for the inverse remove)
    manifestRef   intent id that applied it
    createdAt / appliedAt / revokedAt

WRITE OWNERSHIP: during a LIVE apply/revoke the cockpit skill route
(cockpit/app/api/agents/skill/route.ts) is the sole writer - the catalog
write is coupled atomically to the learned.md FileOp + the approvals
journal, so it cannot be split across two writers. These helpers are for
CLI / inspection / tests and share the exact same schema + atomic idiom;
do NOT run add()/revoke() here concurrently with a live cockpit apply
(single-user local system, sequential access - mirrors created-agents.json).
"""
import os
_ATLAS_HOME = os.environ.get("ATLAS_HOME") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import json
import time
import random
import string
import tempfile
import datetime

CATALOG = os.path.join(_ATLAS_HOME, "data", "skill-catalog.json")

VALID_STATUS = ("proposed", "active", "revoked", "rejected")


def load():
    try:
        with open(CATALOG) as f:
            return json.load(f)
    except Exception:
        return {"skills": []}


def _save(store):
    """Atomic write: tmpfile in the same dir + os.replace (crash-safe)."""
    d = os.path.dirname(CATALOG) or "."
    os.makedirs(d, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        "w", dir=d, suffix=".tmp", delete=False, encoding="utf-8"
    ) as tmp:
        json.dump(store, tmp, indent=2)
        tmp.write("\n")
        tmp_path = tmp.name
    os.replace(tmp_path, CATALOG)


def _new_id():
    rand = "".join(random.choices(string.ascii_lowercase + string.digits, k=6))
    return f"sk-{int(time.time() * 1000)}-{rand}"


def list_skills(agent=None, status=None):
    skills = load()["skills"]
    if agent is not None:
        skills = [s for s in skills if s.get("agent") == agent]
    if status is not None:
        skills = [s for s in skills if s.get("status") == status]
    return skills


def list_active(agent=None):
    return list_skills(agent=agent, status="active")


def get(skill_id):
    for s in load()["skills"]:
        if s.get("id") == skill_id:
            return s
    return None


def trust_score(provenance, verifiers):
    """Trust derived from provenance + verifier count - never self-reported.
    Grounded provenance is the floor; each independent verifier verdict adds
    weight. Capped at 0.95 (a text pattern is never fully 'proven')."""
    score = 0.0
    if provenance and (provenance.get("sourceLessonRef") or provenance.get("researchCitation")):
        score += 0.5
    ship_votes = sum(1 for v in (verifiers or []) if v.get("verdict") == "verified")
    score += min(ship_votes, 2) * 0.225
    return round(min(score, 0.95), 3)


def add(entry):
    """Add a catalog entry. Fills id/timestamps/trustScore if absent.
    Validates status + type. Returns the stored entry."""
    if entry.get("type", "pattern") != "pattern":
        raise ValueError("skill_catalog v1 accepts type='pattern' only (no Type B/C)")
    status = entry.get("status", "proposed")
    if status not in VALID_STATUS:
        raise ValueError(f"status must be one of {VALID_STATUS}, got {status!r}")
    store = load()
    stored = dict(entry)
    stored.setdefault("id", _new_id())
    stored.setdefault("type", "pattern")
    stored.setdefault("createdAt", datetime.datetime.now().isoformat(timespec="seconds"))
    stored["status"] = status
    stored.setdefault(
        "trustScore", trust_score(entry.get("provenance"), entry.get("verifiers"))
    )
    store["skills"].append(stored)
    _save(store)
    return stored


def set_status(skill_id, status):
    if status not in VALID_STATUS:
        raise ValueError(f"status must be one of {VALID_STATUS}, got {status!r}")
    store = load()
    for s in store["skills"]:
        if s.get("id") == skill_id:
            s["status"] = status
            if status == "revoked":
                s["revokedAt"] = datetime.datetime.now().isoformat(timespec="seconds")
            elif status == "active":
                s["appliedAt"] = datetime.datetime.now().isoformat(timespec="seconds")
            _save(store)
            return True
    return False


def revoke(skill_id):
    """Mark a skill revoked. The learned.md inverse-remove is the caller's job
    (the cockpit route does both atomically); this only flips the registry."""
    return set_status(skill_id, "revoked")
