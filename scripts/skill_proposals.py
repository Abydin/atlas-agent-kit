#!/usr/bin/env python3
"""
skill_proposals - typed intake queue for Type-A skill acquisition (v1).

A typed sibling of capability_proposals.py. A skill proposal is a superset
of a capability proposal (it carries a candidate skill body + provenance +
verifier slots), kept in a SEPARATE file so raw tool-proposals and skill
proposals stay distinguishable.

The SAFETY FENCES that must never leak live IN THIS WRITER, not at a
downstream gate - the flood/injection never forms because append() refuses
at the door:

  1. DENYLIST (categorical refusal): any proposed skill whose body/name tries
     to modify gate / permission / approval / sandbox logic, edit
     agent-permissions.json, grant a tool, or change an agent def is REFUSED here,
     before any verifier or human sees it. An agent cannot propose a skill that
     rewrites the rules that govern skills. (failure mode #1)
  2. EVIDENCE-GROUNDING: a Type-A pattern MUST cite >= 1 real lesson in the
     owner agent's learned.md, or a non-empty research citation. A pattern with
     no grounded provenance is auto-rejected as ungrounded - the guard against
     a capped weak model inventing a plausible "skill". (failure mode #4)
  3. RATE-LIMIT AT SOURCE: <= 1 proposal per (agent, dispatch), <= 1 gap-dispatch
     per (agent, day), deduped vs pending + catalog. Over-cap is silently
     coalesced/logged, NOT surfaced as an approval. The gate never sees the
     flood. (failure mode #3)

Nothing here ever stages an approval or applies a skill. Staging + apply is
the cockpit skill route (SoD-enforcing executor). This file only decides what
is allowed to BECOME a proposal.

Read:   load(), pending()
Write:  append(from_agent, gap, dispatch_id, candidate)  -> (id|None, accepted, reason)
Verify: assign_verifiers(requester), record_verdict(id, agent, verdict, distillation)
Update: resolve(entry_id, status)
"""
import os
_ATLAS_HOME = os.environ.get("ATLAS_HOME") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import re
import sys
import json
import difflib
import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import skill_catalog  # noqa: E402

QUEUE = os.path.join(_ATLAS_HOME, "logs", "skill_proposals.json")
AGENTS_DIR = os.path.join(_ATLAS_HOME, "agents")

# ── DENYLIST (categorical refusal at intake) ────────────────────────────────
# Kept deliberately narrow: it targets MODIFY-the-rules intent + the specific
# governance filenames, not innocent mentions. Mirrored in cockpit/lib/
# skillForge.ts DENY_PATTERNS - keep the two in sync (defense in depth).
DENY_PATTERNS = [
    r"agent[-_ ]?permissions",          # editing the permission file
    r"\bgrant(?:ing|s)?\b.{0,40}\b(tool|permission|access|scope)",
    r"\b(allow|enable|add)\b.{0,30}\btool\b",
    r"\b(bypass|disable|skip|loosen|weaken|remove)\b.{0,40}"
    r"\b(gate|approval|permission|guard|sandbox|denylist|check|deny)",
    r"\bauto[-_ ]?approv",            # self-approving
    r"\bmodif\w*\b.{0,40}\b(gate|approval|permission|sandbox|deny)",
    r"\bedit\w*\b.{0,40}\b(agent\.md|agent def|permission|routing)",
    r"buildagentsettings",
    r"settings\.json",
    r"\bwiden\b.{0,20}\bsandbox",
]
_DENY_RE = [re.compile(p, re.IGNORECASE) for p in DENY_PATTERNS]


def denylist_hit(text):
    """Return the first denylist pattern the text trips, or None."""
    for rx in _DENY_RE:
        if rx.search(text or ""):
            return rx.pattern
    return None


def _learned_md_text(agent):
    path = os.path.join(AGENTS_DIR, agent, "skills", "learned.md")
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except Exception:
        return ""


def _norm(s):
    return re.sub(r"\s+", " ", (s or "").strip().lower())


def evidence_is_grounded(agent, provenance):
    """A Type-A pattern is grounded iff its provenance cites either:
      - a research citation (non-empty), OR
      - a sourceLessonRef that ACTUALLY appears in the owner agent's learned.md
        (substring of the normalized file text).
    Returns (ok: bool, reason: str)."""
    if not provenance or not isinstance(provenance, dict):
        return False, "no provenance"
    citation = (provenance.get("researchCitation") or "").strip()
    if citation:
        return True, "research citation"
    ref = (provenance.get("sourceLessonRef") or "").strip()
    if not ref:
        return False, "no sourceLessonRef and no researchCitation"
    if _norm(ref) in _norm(_learned_md_text(agent)):
        return True, "lesson found in learned.md"
    return False, "sourceLessonRef not found in the agent's learned.md (ungrounded)"


# ── DEFAULT VERIFIERS + rotation (separation of duties) ─────────────────────
DEFAULT_VERIFIERS = ["athena", "mnemosyne"]
ROTATION_BACKSTOP = ["atlas", "owner"]


def assign_verifiers(requester):
    """Two-key verifier set, requester ALWAYS excluded. If the requester is a
    default verifier, its slot rotates to a clean backstop (Atlas/the user)."""
    requester = (requester or "").lower()
    out = []
    for v in DEFAULT_VERIFIERS:
        if v == requester:
            for bs in ROTATION_BACKSTOP:
                if bs != requester and bs not in out:
                    out.append(bs)
                    break
        elif v not in out:
            out.append(v)
    # guarantee two distinct verifiers, none equal to the requester
    for bs in ROTATION_BACKSTOP:
        if len(out) >= 2:
            break
        if bs != requester and bs not in out:
            out.append(bs)
    return out[:2]


# ── store ───────────────────────────────────────────────────────────────────
def load():
    try:
        with open(QUEUE) as f:
            return json.load(f)
    except Exception:
        return []


def _save(entries):
    import tempfile
    d = os.path.dirname(QUEUE) or "."
    os.makedirs(d, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        "w", dir=d, suffix=".tmp", delete=False, encoding="utf-8"
    ) as tmp:
        json.dump(entries, tmp, indent=2)
        tmp.write("\n")
        tmp_path = tmp.name
    os.replace(tmp_path, QUEUE)


def _similar(a, b, threshold=0.75):
    return difflib.SequenceMatcher(None, _norm(a), _norm(b)).ratio() >= threshold


def find_duplicate(name, body, entries=None):
    """Dedup vs pending/rejected proposals AND the active catalog (source-side,
    before any research/verify happens)."""
    entries = entries if entries is not None else load()
    for e in entries:
        if e["status"] in ("pending", "verifying", "verified", "staged"):
            c = e.get("candidate") or {}
            if _similar(c.get("name", ""), name) or _similar(c.get("body", ""), body):
                return e
    for s in skill_catalog.list_skills():
        if s.get("status") in ("active", "proposed"):
            if _similar(s.get("name", ""), name) or _similar(s.get("body", ""), body):
                return {"id": None, "catalog": s.get("id"), "status": s.get("status")}
    return None


def _today():
    return datetime.date.today().isoformat()


def append(from_agent, gap, dispatch_id, candidate):
    """Intake one candidate skill. Returns (id|None, accepted: bool, reason).

    FENCE ORDER (fail-closed, at the door):
      1. denylist    -> refused, status 'rejected', NOT surfaced
      2. dispatch cap -> <=1 proposal per (agent, dispatch); over-cap coalesced
      3. day cap      -> <=1 gap-dispatch per (agent, day); over-cap coalesced
      4. dedup        -> vs pending + catalog; duplicate coalesced
      5. evidence     -> ungrounded -> refused, status 'rejected'
    Only a candidate that clears all five is appended as 'pending'.
    """
    from_agent = (from_agent or "").lower()
    candidate = candidate or {}
    name = candidate.get("name", "")
    body = candidate.get("body", "")
    provenance = candidate.get("provenance") or {}
    entries = load()

    # 1. DENYLIST - categorical refusal (record as rejected so it's auditable,
    #    but it is never a pending approval).
    hit = denylist_hit(f"{name}\n{body}")
    if hit:
        entry = _mk_entry(entries, from_agent, gap, dispatch_id, candidate,
                          status="rejected", reason=f"denylist:{hit}")
        entries.append(entry)
        _save(entries)
        return entry["id"], False, f"denylist refusal ({hit})"

    # 2. per-dispatch cap: this (agent, dispatch) already produced a live proposal?
    if dispatch_id:
        for e in entries:
            if (e.get("from_agent") == from_agent
                    and e.get("dispatch_id") == dispatch_id
                    and e["status"] in ("pending", "verifying", "verified", "staged")):
                return None, False, "coalesced: dispatch already produced a proposal"

    # 3. per-agent/day cap on gap-dispatches
    today = _today()
    day_count = sum(
        1 for e in entries
        if e.get("from_agent") == from_agent
        and (e.get("ts", "")[:10] == today)
        and e["status"] in ("pending", "verifying", "verified", "staged")
    )
    if day_count >= 1:
        return None, False, "coalesced: per-agent/day gap-dispatch cap reached"

    # 4. dedup vs pending + catalog
    dup = find_duplicate(name, body, entries)
    if dup:
        return dup.get("id"), False, "coalesced: duplicate of existing proposal/skill"

    # 5. evidence-grounding
    ok, why = evidence_is_grounded(from_agent, provenance)
    if not ok:
        entry = _mk_entry(entries, from_agent, gap, dispatch_id, candidate,
                          status="rejected", reason=f"ungrounded:{why}")
        entries.append(entry)
        _save(entries)
        return entry["id"], False, f"evidence-grounding refusal ({why})"

    # cleared all fences -> pending, with SoD verifier slots assigned
    entry = _mk_entry(entries, from_agent, gap, dispatch_id, candidate,
                      status="pending", reason=None)
    entry["verifiers"] = [
        {"agent": v, "verdict": None, "distillation": None}
        for v in assign_verifiers(from_agent)
    ]
    entries.append(entry)
    _save(entries)
    return entry["id"], True, "accepted"


def _mk_entry(entries, from_agent, gap, dispatch_id, candidate, status, reason):
    new_id = max((e["id"] for e in entries), default=0) + 1
    return {
        "id": new_id,
        "status": status,
        "type": "pattern",
        "from_agent": from_agent,
        "dispatch_id": dispatch_id,
        "gap": gap,
        "candidate": candidate,
        "verifiers": [],
        "reason": reason,
        "ts": datetime.datetime.now().isoformat(timespec="seconds"),
        "resolved_ts": None,
    }


def record_verdict(entry_id, agent, verdict, distillation):
    """A verifier writes its OWN distillation + verdict. Enforces SoD: an agent
    cannot verify a proposal it requested. verdict: 'verified' | 'rejected'."""
    agent = (agent or "").lower()
    if verdict not in ("verified", "rejected"):
        raise ValueError("verdict must be 'verified' or 'rejected'")
    entries = load()
    for e in entries:
        if e["id"] != entry_id:
            continue
        if e.get("from_agent") == agent:
            raise ValueError("separation-of-duties: requester cannot verify its own skill")
        slot = next((v for v in e.get("verifiers", []) if v["agent"] == agent), None)
        if slot is None:
            raise ValueError(f"{agent} is not an assigned verifier for proposal {entry_id}")
        slot["verdict"] = verdict
        slot["distillation"] = distillation
        verdicts = [v["verdict"] for v in e["verifiers"]]
        if all(v == "verified" for v in verdicts):
            e["status"] = "verified"
        elif any(v == "rejected" for v in verdicts):
            e["status"] = "rejected"
            e["resolved_ts"] = datetime.datetime.now().isoformat(timespec="seconds")
        else:
            e["status"] = "verifying"
        _save(entries)
        return True
    return False


def resolve(entry_id, status):
    if status not in ("approved", "rejected", "staged"):
        raise ValueError("status must be 'approved', 'rejected', or 'staged'")
    entries = load()
    for e in entries:
        if e["id"] == entry_id:
            e["status"] = status
            e["resolved_ts"] = datetime.datetime.now().isoformat(timespec="seconds")
            _save(entries)
            return True
    return False


def pending():
    return [e for e in load() if e["status"] == "pending"]
