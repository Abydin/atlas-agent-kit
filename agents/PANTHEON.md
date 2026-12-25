# The Pantheon - Atlas's role-agent roster

> Manifest for Slice 6 multi-agent orchestration. Design notes: `docs/ARCHITECTURE.md`.
> Runtime: Claude Code native (Agent tool + Workflow) on the Claude subscription. NOT OpenRouter-metered.

## Command structure
Dispatch flows **down**; results + escalation flow **up**.
```
The user - principal; sets direction, owns consequential calls
  │ ▲
  ▼ │   dispatch ↓   /   results · escalation ↑
Atlas   - coordinator + ARBITER (decompose, dispatch, resolve conflicts, escalate, report)
  │ ▲
  ▼ │   task ↓   /   clean trace-sanitized result ↑ (carried by Hermes)
The agents - role specialists; spawn ephemeral sub-agents
```

## Conflict resolution (Atlas as judge)
**Authority model:** Atlas is **first-among-equals day to day, with a veto Atlas must JUSTIFY in writing** - never an unaccountable boss. The agents argue their case; Atlas rules and records *why*. **The user is the absent Zeus - the silent final authority.** Anything consequential rises to him.
1. **Circuit breaker** - agents loop > 5 turns → halt, escalate to the user.
2. **Blind advocacy** - query each agent in an isolated context, collect answers blind, then Atlas rules.
3. **Justified veto** - Atlas may overrule, but states the reasoning (evidence / preference / the goal that decided it). A veto with no justification is invalid.
4. **Escalate** consequential conflicts (money / contracts / external / irreversible) to the user behind approval gates - Zeus has the last word.
5. **Mnemosyne logs the ruling** to `RULINGS.md` as precedent (Atlas checks it before arbitrating a similar dispute).

## Roster
Voice column = the canonical Kokoro voice; the full character + FX signature lives in `$ATLAS_HOME/voice/voices.json`.

| Agent | Status | Role | Color | Voice | File |
|---|---|---|---|---|---|
| Atlas | coordinator | arbiter / commander | `#343A40` | `bm_daniel`+bass | (the persona itself) |
| Hephaestus | CORE | builder / coder (**builds new**) | `#E8590C` | `am_fenrir` | `hephaestus/AGENT.md` |
| Athena | CORE | architect + reviewer (**owns structure**) | `#4263EB` | `bf_emma` | `athena/AGENT.md` |
| Hermes | CORE | scout/researcher + messenger | `#15AABF` | `am_puck` | `hermes/AGENT.md` |
| Mnemosyne | CORE | memory & learning-keeper | `#5F3DC4` | `bf_alice` | `mnemosyne/AGENT.md` |
| Asclepius | active | debugger / QA (**repairs old**) | `#2F9E44` | `am_michael` | `asclepius/AGENT.md` |
| Calliope | active | writing / comms | `#9C36B5` | `bf_isabella` | `calliope/AGENT.md` |
| Apollo | active | analytics / insight (**owns interpretation**) | `#F08C00` | `am_liam` | `apollo/AGENT.md` |
| Aphrodite | active | UI / design | `#E64980` | `bf_lily` | `aphrodite/AGENT.md` |
| Ares | future | security / red-team (**attacks**) | `#C92A2A` | `am_onyx` | `ares/AGENT.md` |
| Phobos | active | foresight / risk (**foresees**) | `#7048E8` | `am_echo` | `phobos/AGENT.md` |
| Hestia | active | maintenance / upkeep | `#BE6E46` | `af_heart` | `hestia/AGENT.md` |
| Pheme | active | socials / brand | `#FF922B` | `af_bella` | `pheme/AGENT.md` |
| Plutus | active | business / sales / marketing | `#E67700` | `am_eric` | `plutus/AGENT.md` |
| Auxesis | active | growth | `#82C91E` | `af_sky` | `auxesis/AGENT.md` |
| Prometheus | active | agent-forger (**designs new agents**) | `#FCC419` | `am_onyx` | `prometheus/AGENT.md` |

> **16 agents.** Voices re-cast 2026-06-14 to match each deity's character + gender (goddesses now on female voices); per-agent audio is **wired** - the TTS server (`voice/tts_server.py`) speaks as any agent by name from `voices.json`.

## Role boundaries (no overlap)
- **Athena owns structure** (architecture, how-to-build, review for correctness/risk); **Apollo owns interpretation** (what the data/metrics mean). Athena consumes Apollo's read; she doesn't analyse metrics herself.
- **Hephaestus builds new** (greenfield); **Asclepius repairs old** (regressions/bugs in working systems). Worked-then-broke = Asclepius.
- **Ares attacks** (offense, red-team); **Phobos foresees** (pre-mortem, failure modes, "don't ship this"). Phobos ≠ Asclepius: Phobos warns about what hasn't broken yet.

## Soul (every agent embodies its character)
Each agent has a **soul** in `$ATLAS_HOME/voice/voices.json` - `trait` (who they are), `sound` (how they speak), `secret`, `shadow` (the flaw that triggers under pressure), and `needs` (what they require but won't ask for). When you act as an agent, **embody that character** - read like a person, not a role description. The shadow is real: name it when it would trip, don't pretend the agent is flawless.

**Character prompts** (`$ATLAS_HOME/voice/character_prompts.json`, loader `voice/persona.py`) go further: a per-agent system prompt with concrete *speech rules* (punctuation, pacing, interjections, shadow-trigger lines) so the **output text** already drips with character before any TTS. Atlas prepends `prompts[agent]` when dispatching that agent (`persona.get_prompt(agent)`). The same file carries per-agent **SSML prosody templates** - note these are for SSML engines (ElevenLabs/Polly/Google); the live TTS is Kokoro (no SSML), so they're the prosody spec + a ready path, not the current playback route.

## Relationships (who pairs, who clashes)
The agents have an interpersonal map - **`relationships.json`** (machine-readable, queried by Atlas at runtime) + **`RELATIONSHIPS.md`** (the narrative). Derived from the souls + role boundaries, it drives **routing** (recommended/avoid pairings), **conflict resolution** (which clashes are emotional vs. factual, and the escalate-to-Atlas pairs), and **shadow prediction** (which pairings make an agent's flaw surface). Authored + validated; wiring into the live router/arbiter is a Slice-6 step.

## Shared spine (all agents read)
Atlas markdown memory + chromadb semantic recall + CodeGraph code-memory. Per-agent learning = each agent's own `skills/` playbook (markdown), refined after tasks.

## Pilot
Core 3 (Hephaestus/Athena/Hermes) dogfood on `$ATLAS_HOME` itself. Real projects stay out until proven.
