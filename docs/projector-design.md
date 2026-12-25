# The Projector - a wall screen for the Round Table, not a floating window

## The correction, restated

the user's mental model is literal: he's in a meeting room with the agents, and he wants to look up at the wall and see the thing under discussion - the way a real conference room has a projector or whiteboard everyone in the room can see. What got built (`ProjectorManager` spawning draggable `ProjectorShell` popups from an Overview card) is a desktop-widget model: multiple free-floating mini-windows, launched from a screen that isn't even the meeting room. Wrong metaphor, wrong location. There is exactly one screen on the wall. It has one thing on it at a time. It lives in the room, always in the same place.

---

## 1. Placement

**Docked panel, right side of `RoundTableView`, always present when the room has width for it.** This is the meeting-room wall - it doesn't float, drag, or minimize into a corner; it's architecture, not a widget.

- **Desktop (`lg:` and up):** roster rail (existing, `w-52`) → thread (`min-w-0 flex-1`) → **projector panel in the `RightRail` slot.** `page.tsx:119` mounts `<RightRail>` globally on every view (resizable, `useResizableRail` default 340 / min 260 / max 480, collapsible, `hidden md:flex`) - there is not enough width for roster + thread + a *new* 380px column + the existing 340px RightRail on a real laptop screen, so the projector does not add a fourth column. **Decision: on the Round Table view only, the projector panel takes over the RightRail slot** - same resizable-rail mechanics (reuse `useResizableRail`, same default/min/max), same position, swapped content. `page.tsx` gets a one-line conditional: `view === "roundtable" ? <ProjectorPanel roomId="roundtable" /> : <RightRail onSelectGod={setSelectedGod} />`. Elsewhere (Overview, Fleet, etc.) RightRail is unchanged - the activity feed still owns that slot everywhere it currently does. This is the same "one wall, one thing on it" principle applied to the rail itself: The user doesn't need the global activity feed *and* the meeting-room screen competing for the same strip of the same room.
- **Narrow / tablet (`md`-`lg`):** RightRail is already `hidden md:flex` below `md`, and the projector should follow the same rule for consistency, plus add a mid-width collapse: below `lg` (where `RoundTableView`'s own roster rail also hides, per its current `hidden ... lg:flex`), the projector collapses to a **slim vertical tab strip** (`w-10`, rotated "PROJECTOR" readout label, dot if something's live) that slides over the thread as an overlay on tap (`fixed inset-y-0 right-0 w-[85%] max-w-sm`, glass background, dismiss via the same tab or a close ×).
- **Mobile (`< md`):** same overlay pattern, full-width overlay, reachable from a projector icon button added to the existing mobile top chip row (next to "Add").
- **Agent chat rooms:** **not v1.** Checked `GodDetail.tsx` and the components grepped for `/api/roundtable`/`/api/chat` - there is no separate per-agent "room" surface today. `GodDetail`'s "Open Chat" (`page.tsx:77`, `onOpenChat`) routes into `RoundTableView` itself via `setView("roundtable")` with a prefill message; `GodDetail`'s own message box (`/api/chat/send`, line 785) is a different, simpler ask-panel pattern, not a threaded room. So a `"agent:<id>"` roomId has nothing to dock into yet. **Decision: v1 ships Round Table only.** The store schema (§6) still keys by `roomId` so a future per-agent room can reuse the same API without a rewrite - that's forward-compatibility in the data shape, not a claim that the UI mount point exists today.

Why docked and not floating: a wall screen doesn't move when you're not looking at it, and it doesn't need z-index fights with the composer or the roster. One instance, one location, matches how the user actually described the room.

## 2. Content types

**v1 ships four types - task, report, agent profile, freeform markdown.** Diff/file viewing is **v2**, because it needs a code-rendering surface (syntax highlighting, line numbers) that doesn't exist in the cockpit yet and would double the build. Everything else already has a component to lift from.

| Type | v1? | Source component to reuse | Slide content |
|---|---|---|---|
| **Task** | ✅ | `TaskDetail.tsx` - condense to a card: id, agent badge, desc, progress bar, status pill, subtask checklist | id, desc, col, progress, subtasks |
| **Report** | ✅ | `ReportsView.tsx` renderers (`RawBriefBody`/`BriefLine`/kind badge) - reuse the markdown/log rendering, drop the day-collapse chrome | report key, kind badge, body (truncated with "open full in Reports") |
| **Agent profile** | ✅ | `GodDetail.tsx` / `GOD_REGISTRY` + `SkillsSection`/`/api/agents/:id/skills` - symbol, color, role, soul-line, status, skills list | agent id → identity card + top 3-5 logged skills (full skills list stays in `GodDetail`, this is a summary slide) |
| **Freeform markdown (whiteboard)** | ✅ | `ReactMarkdown` + `remarkGfm` (already a dependency via ReportsView) | raw markdown string, no source object |
| **File / diff** | ⏳ v2 | - | repo path → git diff or file content, needs a code viewer component that doesn't exist yet |

Each slide is `{ type, ref, title, snapshot, projectedBy, ts }` - `snapshot` is a shallow copy of the source data at projection time (task fields, report body, etc.), not a live subscription. **Decision: snapshot, not live-sync.** A live-updating projector means every consumer re-renders on poll; a meeting-room screen showing what was true when someone put it up is the correct mental model (you don't expect a real projector slide to repaint itself mid-sentence) and it's dramatically simpler to build. Freshness is solved by re-projecting, not by websockets.

## 3. How content gets up there

**Ship (a) and (c) in v1. Cut (b) - hand it to Hephaestus as a fast-follow, not v1.**

**(a) Explicit projection - ships v1, primary path.**
- A **"Project" button** on `TaskDetail` (header, next to close ×) and on report rows in `ReportsView` - both already render inside the same page shell that owns `RoundTableView`, so this needs a shared callback threaded down from `page.tsx` (same pattern as `onSelectGod`/`onSelectTask`).
- A **`/project` command in the Round Table composer input**: `/project t-123` (task), `/project report:brief-2026-07-02` (report), `/project agent:hephaestus` (profile), `/project` alone with no arg but text after it → freeform markdown of whatever follows (`/project ## Notes\n...`). Parsed client-side in `RoundTableView`'s `send()` before it's treated as a chat message - a slash-prefixed line never gets sent to the agents, it's intercepted and turned into a projector-store write.
- Why (a) first: it's the "I want to show you this" motion the user actually described, it requires no agent behavior change, and it's the same interaction whether he's clicking a card or typing a command.

**(c) Auto-follow suggestion - ships v1, secondary/assistive.**
- When a agent's reply or the user's message contains a bare task-id pattern (`t-\d+`, matching the existing task-id format visible in `TaskDetail`/`tasks.json`), the projector panel shows a **small dismissible suggestion chip** at the top of the panel: *"t-1783004680574 mentioned - project it?"* with a one-click accept and an × to dismiss. It never auto-switches the slide. Detection is a regex over new message text as it lands in `RoundTableView`, no agent changes required - pure frontend, cheap to build, matches the "never auto-switches without a click" requirement exactly.

**(b) Agent-emitted marker - designed now, NOT v1.**
Reasoning: agents speak through `/api/roundtable`, which calls into `roundtable_engine.py`/tmux sessions and returns plain text into the chat bubble; there is currently zero structured-marker parsing anywhere in that path (checked `roundtable_engine.py` - no marker convention exists yet). Adding it means: (1) prompting every agent's system context to know the marker exists and when to use it, (2) parsing it out of the response text in `RoundTableView.callGod` without leaking it into the visible bubble, (3) making sure quoted/hypothetical mentions of the marker syntax in a agent's *prose* don't false-trigger. That's real scope creep for a "one-task sized" build. Spec it so Hephaestus can pick it up clean later:

```
PROJECT: task t-123
PROJECT: report brief-2026-07-02
PROJECT: agent athena
```
- a line matching `^PROJECT: (task|report|agent) (\S+)$` anywhere in a agent's response text, stripped from the rendered bubble, converted into the same projector-store write as `/project`. `projectedBy` becomes the agent's id instead of `"owner"`. Implementation slot: `RoundTableView.callGod`'s response handling, right where `data.answer` is received - one regex match + strip before the bubble is created.

## 4. Interaction

**Current slide:**
- Header: type badge (color-matched: task=cyan `#22d3ee` col-color already used in `TaskDetail`, report=kind-color from `ReportsView.KIND_COLOR`, agent=agent's own color, markdown=`var(--accent)`), title, "projected by X · 2m ago" in `readout` micro-text (matches existing `readout` class convention seen in `Bubble`/`RosterRow`).
- Body: type-specific renderer from the table above, scrollable within the panel.
- Footer: **Clear** button (blank the screen, ghost/outline style matching `ProjectorShell`'s close button treatment) - sets current slide to `null`, panel shows an idle state ("The screen is dark. Project a task, report, or note to begin." - echoing the existing empty-thread copy style in `RoundTableView`).

**History strip:** a thin horizontal row of small thumbnail chips (type icon + truncated title, ~28px tall) pinned below the header, most-recent-first, scrollable. Click a chip to re-show that slide as current (doesn't delete it from history, just changes `currentIndex`). Cap at last 12 entries per room - older ones drop off; this is a meeting aid, not an archive (reports/tasks are the archive).

**Who projected what:** every history entry stores `projectedBy` (`"owner"` or a agent id) and is shown as a small colored dot on the chip (the user = `var(--text)`/neutral, agent = their registry color) plus the readout line on the active slide. This answers "who put this up" without needing a separate log view.

## 5. Removal plan

- **Delete:** the "Floating Projectors" section in `OverviewView.tsx` (~line 1037-1040+ block, the `spawn("chat"|"status"|"roster")` buttons and surrounding card) and its `useProjectors()` import/call (line 3, 935).
- **Delete:** `ProjectorManager.tsx` entirely (the context provider, `MiniChat`, `SystemStatus`, `GodRoster` presets, cascade-position spawning) - none of its three presets are the v1 content types (task/report/agent-profile/markdown), and the spawn/cascade/multi-instance model is exactly the floating-window pattern being replaced. Also remove its wrap in `app/page.tsx` (lines 27, 65, 134) - `<ProjectorManager>` around `<main>` goes away entirely.
- **Salvage from `ProjectorShell.tsx`:** the mount/unmount fade-transition CSS (`opacity`/`transform` with `cubic-bezier(0.22,1,0.36,1)`, lines 89-93) - reuse that exact easing for the docked panel's slide-in/out and the narrow-width overlay's slide animation, so the motion language stays consistent. The drag logic, resize, minimize, and `fixed`-position window chrome are not needed - a docked panel doesn't drag or resize by hand. `ProjectorShell.tsx` itself gets deleted; only the transition timing constant is copied into the new `ProjectorPanel.tsx`.
- **Agent profile's existing single-agent summary in `GodDetail.tsx`** is untouched - the projector's "agent profile" slide is a smaller reuse of `GOD_REGISTRY` data, not a replacement for the full `GodDetail` room.

## 6. Implementation plan for Hephaestus

One task, ordered so it's choppable if it runs long (cut points marked).

**State/API layer**
1. `cockpit/lib/paths.ts` - add `paths.projectors` → `data/projectors.json`.
2. `cockpit/app/api/projectors/route.ts` - new route, `jsonStore`-backed (pattern-match `app/api/tasks/route.ts`):
   - Store shape: `{ rooms: Record<roomId, { current: Slide | null, history: Slide[] }> }` where `roomId` is `"roundtable"` for the shared room and `"agent:<id>"` per agent chat.
   - `Slide = { id, type: "task"|"report"|"agent"|"markdown", ref: string, title: string, snapshot: unknown, projectedBy: string, ts: number }`.
   - `GET ?room=roundtable` → current room state. `POST` → project a new slide (push to history, set current). `PATCH { room, action: "clear" }` → set current to null. `PATCH { room, action: "select", slideId }` → set current to an existing history entry (for clicking old chips).
3. Test list: project→GET returns it as current; project twice→history has both, current is latest; clear→current null, history intact; select old id→current points at it without duplicating history; unknown room→empty default, no crash; malformed POST body→400 not 500.

**Components**
4. `cockpit/components/ProjectorPanel.tsx` - new. Docked container reusing `useResizableRail` (same hook `RightRail` uses - same defaults, so it feels like the same rail, just different content) for desktop width; narrow-width overlay + tab per §1. Polls `/api/projectors?room=X` (refetch-after-write plus a slow 10s poll as a safety net, not `SystemStatus`'s always-on 6s interval - this doesn't need that rapid a feedback loop).
5. Slide renderers inside `ProjectorPanel.tsx` (or a `projector-slides/` subfolder if it gets long): `TaskSlide` (condensed from `TaskDetail`'s field set), `ReportSlide` (reuse `RawBriefBody`/markdown rendering from `ReportsView`), `GodSlide` (from `GOD_REGISTRY`), `MarkdownSlide` (`ReactMarkdown` + `remarkGfm`, already imported elsewhere).
6. History strip + clear button + idle state, per §4.
7. **Cut point if running long:** ship task + markdown slide types only for the first pass, stub report/agent as "coming soon" placeholders - task is the type the user explicitly named, markdown is the fallback that covers everything else.

**Wiring**
8. `page.tsx`: swap the RightRail slot conditionally - `view === "roundtable" ? <ProjectorPanel roomId="roundtable" /> : <RightRail onSelectGod={setSelectedGod} />` (§1). `RoundTableView.tsx` itself doesn't grow a new column; it keeps its current roster/thread split, the panel lives one level up in the same slot RightRail already occupies. Intercept `/project ...` in `RoundTableView.send()` before it becomes a chat message - parse, POST to `/api/projectors`, short-circuit (don't call `callGod`). Add the auto-follow regex-suggestion chip (§3c) reading new message text as it's appended to `messages` (this chip renders inside `ProjectorPanel`, which needs read access to the latest message text - pass it down from `page.tsx` or lift a small shared "latest round-table text" piece of state; simplest is `RoundTableView` posting the suggestion candidate to the projector store as a non-current pending suggestion, so `ProjectorPanel` only ever reads from `/api/projectors`, not from `RoundTableView`'s internal state).
9. `TaskDetail.tsx`: add a "Project" icon button in the header row, calls the projector POST for `{ type: "task", ref: task.id, snapshot: task }`. Needs a `roomId` prop or a fixed default of `"roundtable"` if Task Detail is opened from outside a room context - **decision: always project to `"roundtable"`** regardless of where `TaskDetail` was opened from, since that's the one room with a wall screen in v1; document this so it's not a silent bug when agent-chat rooms are added later.
10. `ReportsView.tsx`: same "Project" affordance per report row, `{ type: "report", ref: report.key, snapshot: report }`.
11. `OverviewView.tsx` + `ProjectorManager.tsx` + `ProjectorShell.tsx`: deletions per §5. `app/page.tsx`: unwrap `<ProjectorManager>`.

**Cut point if the whole task runs long:** ship steps 1-8 only (API + panel + Round Table wiring + task/markdown slide types, no report/agent slide types, no `/project` from `TaskDetail`/`ReportsView` buttons - command-line `/project t-123` covers the task case end to end). Removal (step 11) happens regardless of how much of the rest ships, since a half-migrated state with both old and new projector code live is worse than either alone.

---

**Summary of v1 scope:** docked panel in Round Table only, occupying the existing `RightRail` slot for that view (no agent-chat room exists to dock into yet - store schema is room-keyed so that's a clean follow-up, not a rebuild) · task + report + agent + markdown slide types (report/agent are the first thing to cut if the build runs long) · explicit `/project` command + card buttons + auto-follow suggestion chip · current slide + history strip + clear · agent-emitted `PROJECT:` marker specified but deferred to a follow-up task · Floating Projectors card, `ProjectorManager`, `ProjectorShell` all deleted, only the fade-transition easing salvaged.
