# Design: Unified Conversation Capture & Persistence (t-232 + t-315)

**Author:** Athena · **Date:** 2026-07-11 · **Status:** approved-for-build, Phase 1 in flight

Design for capturing + persisting multi-agent conversations (Round Table councils, agent↔Atlas asks, direct agent chat) into a durable, writable store surfaced in the read-only Conversations page. Supersedes the sessionStorage-only live layer (t-314) by adding a durable history tier above it.

## Grounding (verified against code)
- `cockpit/app/api/conversations/route.ts` is GET-only, derives you↔Atlas turns from `flight_recorder.jsonl` (`groupBySession` in `cockpit/lib/conversations.ts`). Agent dialogue absent by construction.
- Round Table holds the full thread client-side (`RoundTableView.tsx` `messages` via `usePersistentState` → sessionStorage, tab-scoped).
- `/api/roundtable` is a stateless per-agent engine caller; writes nothing.
- Write primitives already trusted: `lib/jsonStore.ts` (`writeJsonAtomic`) and `lib/ledger.ts` (JSONL `appendFileSync`).
- `paths.roundtable = data/roundtable.json` is declared but unused.
- **Hard boundary:** dispatched-agent reasoning (tmux/agent path) never transits a cockpit request → not capturable via API hook. Only cockpit-mediated chat is.

## Store: single append-only JSONL `logs/conversations.jsonl`, folded by `conversationId`
Mirrors `flight_recorder.jsonl` / `dispatch_ledger.jsonl` - append is line-atomic, no read-modify-write races, tolerant readers are an existing pattern. Two record kinds in one file:

```
{ kind:"meta", conversationId:"c-<epochms>-<rand6>", type:"council"|"ask"|"direct",
  title, participants:[...], status:"live"|"saved"|"ended", ts, updatedAt, createdBy }
{ kind:"turn", conversationId, turnId, role:"convener"|"agent"|"synthesis"|"atlas"|"you",
  speaker, text, ts, round?:N }
```
- `conversationId` minted client-side at session start (join key for append + resume + merge). "Last meta wins" fold.
- Rejected: (B) `data/conversations.json` state store - per-turn read-modify-write is race-prone; (C) split JSONL+index - drift surface.

## Write path - client ships turns; API appends (board-wipe/API-only respected)
`app/api/conversations/route.ts` gains POST + PATCH (keep GET):
- `POST {conversationId, type, meta?, turns:[...]}` - first call appends `meta`, always appends `turns`. Best-effort non-throwing (like `appendLedger`).
- `PATCH {conversationId, action:"save"|"end", title?, status?}` - appends new meta (seal).

Capture points:
1. **Round Table (P1):** in `RoundTableView.send()`, mint `conversationId` on first send; after each completed round POST `[convener, ...replies, synthesis]` with `round:N`. **Auto-append-per-round = the safety net** (no loss on tab close).
2. **End & Save button (P1):** new RT header control (next to CLEAR) → `PATCH action:"save"` + title; flips live→saved (names/seals; data already appended).
3. **Ask panel (P2):** after each `/api/ask`, POST `{you,atlas}` pair, `type:"ask"`, id per task-entity.
4. **Direct agent chat (P2):** same, `type:"direct"`.

Client-driven (not a server hook in `/api/roundtable`) because the client already assembles the full round incl. synthesis; keeps the engine route pure. Save timing = per-round auto-append (durability) + explicit End (naming). Reject save-only-on-End (loses on tab close) and beforeunload (unreliable).

## Resume
`conversationId` is the key. `GET ?id=<cid>` → folded thread. Conversations inbox "Resume" → RoundTable `?resume=<cid>` → seed participants+messages from the store (reuse the existing one-shot context-seed path, store wins over stale cache), status→live; continuing appends `round:N+1` to same id.

## sessionStorage relationship (drift control)
Durable store is authoritative; **sessionStorage is a derived UI cache, never a second truth.** One-way flow: user action → per-round POST → store; store → (resume) → sessionStorage. Persist `conversationId` in sessionStorage so refresh keeps appending to the same conversation. NEVER reconstruct the store from sessionStorage on a timer/unload (the drift trap).

## Conversations merge (extend read, don't break derivation)
`GET /api/conversations` returns unified threads from 2 sources normalized to one shape:
- Source 1 (unchanged): flight-recorder you↔Atlas → `groupBySession`, tag `type:"atlas"`.
- Source 2 (new): fold `logs/conversations.jsonl` → threads `type:"council"|"ask"|"direct"` with title/participants/status.
- Return `{threads:[...], turns:[...]}` (keep legacy `turns` key). `ConversationsView` renders per `thread.type` (reuse RoundTable `Bubble` visuals for councils). Dispatch-events section stays as the label-only view of the uncapturable path.

## Phased build
- **Phase 1 - council save end-to-end:** `lib/conversationStore.ts` (types, `appendConversation`, `foldConversations`, `newConversationId`); POST+PATCH on the route; RoundTableView mint+per-round POST + End&Save; extend GET merge + council rendering; resume via `?resume=`.
- **Phase 2 - ask/direct capture:** AskPanel + direct chat post pairs; render types.
- **Phase 3 (later, separate task):** background dispatch reasoning via a flight-recorder-style scanner over agent transcripts - NOT in the cockpit request path.

## Biggest risk
**Capture-point coverage, not drift.** Dispatched-agent reasoning never flows through a cockpit API, so this captures conversational content only. Don't let Conversations imply "all agent dialogue captured" - keep an honest narrowed scope note (edit `ConversationsView.tsx` note to the narrower truth, don't delete). Secondary: per-round POST failure silently losing a round → best-effort append + a small non-blocking "not saved" indicator (surface, never silent-drop).

## Verify criteria
2-agent round → close tab → reopen Conversations → council appears with both agents + synthesis (proves durability beyond sessionStorage); End&Save shows title+saved; resume reloads history + continues same id (no fork); flight-recorder threads still render; concurrent Ask + RT round both persist uncorrupted; `foldConversations` tolerates a corrupted line.

## Files
- New: `cockpit/lib/conversationStore.ts`, `logs/conversations.jsonl` (runtime)
- Edit: `cockpit/app/api/conversations/route.ts`, `cockpit/components/RoundTableView.tsx`, `cockpit/components/ConversationsView.tsx`, `cockpit/lib/conversations.ts`
- P2: `cockpit/components/AskPanel.tsx`
