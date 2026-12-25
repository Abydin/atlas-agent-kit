# Pantheon handoff / result contract

> The shape every agent returns and Hermes carries. Keystone of the orchestration - without it, results degrade into free-form prose each agent re-interprets. (Identified by Athena's first scaffold review, 2026-06-12.)

Every agent, on finishing its part, returns a **result block** in this shape. Hermes relays only this (never the agent's internal monologue). Atlas arbitrates on these. Mnemosyne distills these.

```yaml
task_id:   <stable id for the overall task; same across all hops>
from:      <agent name, e.g. hephaestus>
to:        <next recipient: an agent name, or "atlas" to report up>
status:    done | blocked | needs_decision | failed
summary:   <one or two lines: what was produced/found/decided>
payload:   <the actual deliverable - a diff, findings list, briefing, ruling>
evidence:  <how it was verified - test output, CodeGraph impact, citations; [] if none>
concerns:  <risks/uncertainties to surface, or []>
next:      <suggested next step, or null>   # advisory only - Atlas decides routing
```

## Rules
- **`next` is advisory.** An agent may suggest the next hop; **Atlas decides** the actual routing. Hermes transports; he does not choose hops. (Resolves the Hermes-vs-Atlas routing seam Athena flagged.)
- **`status: failed` ≠ conflict.** An agent erroring out (bad build, tool failure) returns `failed` with the error in `payload`. That goes to Atlas, who decides retry/reassign - distinct from two agents *disagreeing* (which is the conflict/arbitration path).
- **`status: needs_decision`** is how an agent escalates a genuine fork to Atlas (and Atlas to the user if consequential).
- **Trace-sanitized:** `payload` + `summary` + `evidence` only. No chain-of-thought, no raw scratch. Hermes strips anything outside these fields.
- **One `task_id` per task**, constant across every hop, so Mnemosyne can stitch the full history and Atlas can apply the circuit breaker.

## Circuit-breaker turn unit (resolves the "5 turns" ambiguity)
A **turn = one agent result block** under a given `task_id`. The breaker counts result blocks. At **5** for a single task without reaching `status: done`, Atlas halts the cascade and escalates to the user. (Not per-Hermes-hop, not per-Atlas-round - per result block.)
