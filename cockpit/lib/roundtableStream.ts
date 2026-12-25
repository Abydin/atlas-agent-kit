import { readRuntime } from "@/lib/model";
import { extractArtifact, extractInvites, type InviteMarker } from "@/lib/projector/extractArtifact";
import { loadAgents } from "@/lib/pantheon";
import { AGENT_NAMES } from "@/lib/agents";
import { selectTopicContext, type TopicSource } from "@/lib/roundtableContext";
import { runPerformDispatch } from "@/lib/roundtablePerform";
import {
  resolveTurnTier,
  planRound,
  runFacilitatorSynthesis,
  runAgentTurn,
  partitionInvites,
  type RoundReply,
  type PlannedSummon,
} from "@/lib/roundtableFacilitator";

/**
 * Round Table streaming orchestration (t-335). Extracted verbatim (behavior-preserving)
 * from app/api/roundtable/route.ts so the route can become a thin NDJSON transport
 * wrapper. `runRound` drives the ENTIRE round and funnels every observable step through
 * `emit`, one RoundEvent at a time; `collectRound` is a non-streaming adapter that folds
 * the same events back into the legacy one-shot JSON response shape, used while the
 * transport is still atomic (commit 1) and by any caller that wants the old contract.
 */

/** Honest notice when there is nothing to synthesize (G3, Phobos pre-mortem gate): never
 * spend a metered real-Claude call on an empty transcript. */
const NO_REPLIES_TEXT = "(no replies to synthesize)";

/** Honest notice shown when the synthesis text comes back empty/whitespace (G2). */
const SYNTHESIS_UNAVAILABLE_TEXT = "(synthesis unavailable)";

// Budget guard (Phobos FM-2): each perform is one real, up-to-175s Claude dispatch on a
// metered plan. Hard-cap performs per round so a mis-emitted or repeated ::invite storm
// can never fan out unbounded real spend. Overflow invites get an honest "budget reached"
// notice, never a silent drop.
const PERFORM_CAP_PER_ROUND = 2;

export type RoundEvent =
  | { type: "plan"; agenda: string; speakers: string[]; summons?: PlannedSummon[] }
  | { type: "turn"; index: number; agent: string; text: string; ok: boolean }
  | { type: "invited"; agents: string[] }
  | { type: "perform_dropped"; agent: string; text: string }
  | { type: "perform_start"; agent: string; reason: string }
  | { type: "perform_result"; agent: string; ok: boolean; text: string }
  | { type: "synthesis"; agent: "atlas"; text: string; modelPath: string; capped: boolean }
  | { type: "heartbeat"; ts: number }
  | {
      type: "done";
      agenda: string;
      invited: string[];
      performed: { agent: string; ok: boolean }[];
      modelPath: string;
      capped: boolean;
    }
  | { type: "error"; error: string };

export type EmitFn = (evt: RoundEvent) => Promise<void> | void;

export interface RunRoundParams {
  topic: string;
  participants: string[];
  lastSpeakers: string[];
  firstRound: boolean;
  topicSource?: TopicSource;
  projectContext?: string;
  /** Wired from req.signal (commit 2). Checked BEFORE starting each perform dispatch
   * and BEFORE synthesis so a gone client never opens a new metered Claude call. */
  signal?: AbortSignal;
}

/**
 * Auto-present a single turn's artifact (t-322). Extracts a salient artifact (fenced
 * code, media URL, ::present/::annotate markers) from `rawAnswer`, fires the projection
 * to room=roundtable in the BACKGROUND (never awaited, never able to break or delay the
 * round reply), and returns the CLEANED text (markers stripped) for the transcript.
 * Ported verbatim from app/api/roundtable/route.ts.
 */
export function autoPresentTurn(rawAnswer: string, agentId: string): string {
  const { slide, annotations, cleanedText } = extractArtifact(rawAnswer);

  if (slide || annotations.length) {
    void (async () => {
      try {
        const base = process.env.COCKPIT_BASE_URL ?? "http://localhost:8444";

        let current: { id?: string; projectedBy?: string } | null = null;
        try {
          const r = await fetch(`${base}/api/projectors?room=roundtable`, {
            signal: AbortSignal.timeout(5000),
          });
          if (r.ok) current = (await r.json())?.current ?? null;
        } catch {
          // best-effort read
        }

        let targetSlideId: string | null = null;
        if (slide) {
          const ownerPinned = current?.projectedBy === "owner";
          if (ownerPinned) {
            console.log(
              "[roundtable] auto-present skipped (owner pin); annotations attach to the pinned slide",
            );
            targetSlideId = current?.id ?? null;
          } else {
            const posted = await fetch(`${base}/api/projectors`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ room: "roundtable", ...slide, projectedBy: agentId }),
              signal: AbortSignal.timeout(5000),
            });
            if (posted.ok) targetSlideId = (await posted.json())?.current?.id ?? null;
          }
        } else {
          targetSlideId = current?.id ?? null;
          if (!targetSlideId) {
            console.log("[roundtable] annotations dropped: nothing on the wall to point at");
          }
        }

        if (targetSlideId && annotations.length) {
          for (const annotation of annotations) {
            await fetch(`${base}/api/projectors`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                room: "roundtable",
                action: "annotate",
                slideId: targetSlideId,
                annotation: {
                  id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  author: agentId,
                  ts: Date.now(),
                  ...annotation,
                  color: annotation.color ?? "#818cf8",
                },
              }),
              signal: AbortSignal.timeout(5000),
            });
          }
        }
      } catch (err) {
        console.error("[roundtable] auto-present failed:", err);
      }
    })().catch((err) => console.error("[roundtable] auto-present failed:", err));
  }

  return cleanedText;
}

/**
 * Drives one entire Round Table round, funneling every observable step through `emit`
 * as a RoundEvent. Never throws to the caller on a normal completion or a round-internal
 * failure (those become honest-notice turns/synthesis text, matching the pre-stream
 * behavior); a genuinely unexpected exception (e.g. planRound/loadAgents throwing) is
 * caught here and turned into a single terminal `error` event instead of crashing the
 * stream. Exactly one terminal event (`done` XOR `error`) is ever emitted.
 */
export async function runRound(params: RunRoundParams, emit: EmitFn): Promise<void> {
  try {
    const { topic, participants, lastSpeakers, firstRound, signal } = params;
    const runtimeState = readRuntime();
    const tier = resolveTurnTier("atlas", { runtime: runtimeState });
    const { injectBoard, contextText } = selectTopicContext({
      source: params.topicSource ?? "board",
      projectContext: params.projectContext,
    });

    const agents = loadAgents();
    // Phase 2.5b: the async LLM-backed planner, warm-session driven, falls back to the
    // deterministic heuristic on every capped/parked/aborted/error/unparseable/invalid
    // outcome (planRound never throws) - see roundtableFacilitator.ts for the chain.
    // transcript is always [] in v1 (no cross-round transcript threading yet).
    const plan = await planRound({
      topic,
      participants,
      agents,
      lastSpeakers,
      firstRound,
      transcript: [],
      runtime: runtimeState,
      signal,
    });

    // A3: atlas is synthesis-only, never a speaker. runAgentTurn("atlas") would resolve to
    // the shared `atlas` session, which sendAndAwaitReply refuses as a speak turn - so
    // atlas is filtered out here even if it slips into participants/plan.speakers.
    const speakers = plan.speakers.filter((g) => g !== "atlas");

    await emit({ type: "plan", agenda: plan.agenda, speakers, summons: plan.summons });

    // Drive every speak turn in PARALLEL (Promise.allSettled). Each speaker resolves its
    // OWN tier: uncapped -> the agent's real Claude session; capped -> the free floor.
    // Because turns run concurrently there is no intra-round prior-reply threading (each
    // agent answers the topic independently) - intended. The mapped fn catches internally
    // (mirroring the old allSettled rejection path) so it can ALWAYS emit exactly one
    // `turn` event per speaker, in completion order, before returning its accounting
    // tuple - the post-loop step below only AGGREGATES, it never re-emits.
    const results = await Promise.allSettled(
      speakers.map(async (agentId, i) => {
        let text: string;
        let ok: boolean;
        let invites: InviteMarker[] = [];
        try {
          const turnTier = resolveTurnTier(agentId, { runtime: runtimeState });
          const turnResult = await runAgentTurn({
            agentId,
            topic,
            contextText,
            injectBoard,
            tier: turnTier,
          });
          // Capture invites BEFORE auto-present so a summon reason is never misread as
          // an artifact URL/code, and never leaks into the displayed transcript.
          const extracted = extractInvites(turnResult.text, AGENT_NAMES);
          invites = extracted.invites;
          const presented = autoPresentTurn(extracted.cleanedText, agentId);
          // A4: a fulfilled-but-empty turn (e.g. a pure-artifact answer that
          // autoPresentTurn stripped to "") is recorded as an honest notice and does NOT
          // count as a real reply - so the G3 guard never spends a metered synthesis on
          // nothing.
          ok = !!presented.trim();
          text = ok ? presented : `(${agentId} gave no spoken opinion)`;
        } catch (err) {
          ok = false;
          text = `(${agentId} failed to respond: ${err instanceof Error ? err.message : String(err)})`;
        }
        await emit({ type: "turn", index: i, agent: agentId, text, ok });
        return { agentId, text, ok, invites };
      }),
    );

    const replies: RoundReply[] = [];
    const allInvites: InviteMarker[] = [];
    let realReplyCount = 0;
    speakers.forEach((agentId, i) => {
      const r = results[i];
      // The mapped fn above never rejects (it catches internally), so this is always
      // fulfilled in practice; the fallback mirrors the pre-stream honest notice for
      // defensive parity.
      const value =
        r.status === "fulfilled"
          ? r.value
          : { agentId, text: `(${agentId} failed to respond: ${String(r.reason)})`, ok: false, invites: [] };
      replies.push({ agent: agentId, text: value.text });
      allInvites.push(...value.invites);
      if (value.ok) realReplyCount += 1;
    });

    // Phase 2: honor summons emitted by the speak turns. mode=perform runs off-table NOW
    // (real result re-enters this round); mode=speak seats the agent for the NEXT round.
    // Phase 2.5b: the Facilitator's own planned summons merge into the SAME pipeline,
    // listed FIRST so planned intent wins the first-mention dedup over a reactive
    // ::invite for the same agent.
    const mergedInvites = [...plan.summons, ...allInvites];
    const { performInvites, speakInvites } = partitionInvites(mergedInvites, participants);
    await emit({ type: "invited", agents: speakInvites });

    const performToRun = performInvites.slice(0, PERFORM_CAP_PER_ROUND);
    const performDropped = performInvites.slice(PERFORM_CAP_PER_ROUND);
    for (const inv of performDropped) {
      const text = `(${inv.agent} not performed: per-round perform budget (${PERFORM_CAP_PER_ROUND}) reached)`;
      replies.push({ agent: inv.agent, text });
      await emit({ type: "perform_dropped", agent: inv.agent, text });
    }

    const performResults = await Promise.allSettled(
      performToRun.map(async (inv) => {
        // Never open a new metered Claude call for a gone client.
        // TODO(fast-follow): propagate signal into runPerformDispatch/runHeadlessDispatch
        // so an already-in-flight perform dispatch can be cancelled too, not just
        // stage-boundary-guarded here.
        if (signal?.aborted) {
          const text = `(${inv.agent} not performed: client disconnected)`;
          return { agent: inv.agent, ok: false, text };
        }
        await emit({ type: "perform_start", agent: inv.agent, reason: inv.reason });
        try {
          const pr = await runPerformDispatch({ agent: inv.agent, reason: inv.reason, topic });
          const presented = autoPresentTurn(pr.conclusion, inv.agent) || pr.conclusion;
          await emit({ type: "perform_result", agent: inv.agent, ok: pr.ok, text: presented });
          return { agent: inv.agent, ok: pr.ok, text: presented };
        } catch (err) {
          const text = `(${inv.agent} perform failed: ${err instanceof Error ? err.message : String(err)})`;
          await emit({ type: "perform_result", agent: inv.agent, ok: false, text });
          return { agent: inv.agent, ok: false, text };
        }
      }),
    );

    const performed: { agent: string; ok: boolean }[] = [];
    performResults.forEach((pr, i) => {
      const agent = performToRun[i].agent;
      const value =
        pr.status === "fulfilled" ? pr.value : { agent, ok: false, text: `(${agent} perform failed: ${String(pr.reason)})` };
      replies.push({ agent: value.agent, text: value.text });
      performed.push({ agent: value.agent, ok: value.ok });
      if (value.ok && value.text.trim()) realReplyCount += 1;
    });

    // Closing synthesis: real Claude when uncapped, free floor when capped. G3: refuse
    // to spend a metered real-Claude call synthesizing an empty transcript. Gate on real
    // successful replies, not raw reply count -- a round where every speak turn failed
    // (engine down) still pushes a failure-notice reply per speaker, so `replies.length`
    // alone would still fire the metered call on a transcript of nothing but failures.
    let synthText: string;
    let modelPath = tier.modelPath;
    if (realReplyCount === 0) {
      synthText = NO_REPLIES_TEXT;
    } else if (signal?.aborted) {
      // Never open a new metered Claude call for a gone client.
      synthText = "(synthesis skipped: client disconnected)";
    } else {
      try {
        // G4: no auto-retry -- a failed synthesis reports the error and stops, exactly
        // once.
        const synth = await runFacilitatorSynthesis({
          topic,
          replies,
          useClaude: tier.useClaude,
          projectContext: contextText,
          injectBoard,
        });
        // G2: re-apply the guard after autoPresentTurn -- a pure-artifact synthesis (no
        // prose, only a slide/annotation marker) strips to an empty cleanedText and must
        // not slip a blank through.
        synthText = autoPresentTurn(synth.text, "atlas") || SYNTHESIS_UNAVAILABLE_TEXT;
        modelPath = synth.modelPath;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        synthText = `(Atlas synthesis failed: ${msg})`;
      }
    }

    await emit({ type: "synthesis", agent: "atlas", text: synthText, modelPath, capped: tier.capped });
    await emit({
      type: "done",
      agenda: plan.agenda,
      invited: speakInvites,
      performed,
      modelPath,
      capped: tier.capped,
    });
  } catch (err) {
    await emit({ type: "error", error: err instanceof Error ? err.message : String(err) });
  }
}

export interface LegacyRoundResult {
  ok: true;
  agenda: string;
  turns: { role: "agent"; agent: string; text: string }[];
  synthesis: { role: "synthesis"; agent: "atlas"; text: string };
  modelPath: string;
  capped: boolean;
  invited: string[];
  performed: { agent: string; ok: boolean }[];
}

/**
 * Non-streaming adapter: runs a whole round and folds the emitted events back into the
 * legacy one-shot JSON contract app/api/roundtable/route.ts returned pre-t-335. Used
 * while the route was still atomic (commit 1 of the stream migration) so the transport
 * flip could land as its own, separately-verifiable commit.
 */
export async function collectRound(
  params: Omit<RunRoundParams, "signal">,
): Promise<LegacyRoundResult> {
  let agenda = "";
  const speakTurns: { role: "agent"; agent: string; text: string }[] = [];
  const tailTurns: { role: "agent"; agent: string; text: string }[] = [];
  let synthesis: { role: "synthesis"; agent: "atlas"; text: string } = {
    role: "synthesis",
    agent: "atlas",
    text: "",
  };
  let modelPath = "";
  let capped = false;
  let invited: string[] = [];
  let performed: { agent: string; ok: boolean }[] = [];
  let errorMsg: string | null = null;

  await runRound(params, (evt) => {
    switch (evt.type) {
      case "plan":
        agenda = evt.agenda;
        break;
      case "turn":
        // Events arrive in COMPLETION order (fast-before-slow); the legacy JSON
        // contract preserves SPEAKER order, so place by index, not arrival order.
        speakTurns[evt.index] = { role: "agent", agent: evt.agent, text: evt.text };
        break;
      case "perform_dropped":
        tailTurns.push({ role: "agent", agent: evt.agent, text: evt.text });
        break;
      case "perform_result":
        tailTurns.push({ role: "agent", agent: evt.agent, text: evt.text });
        break;
      case "invited":
        invited = evt.agents;
        break;
      case "synthesis":
        synthesis = { role: "synthesis", agent: "atlas", text: evt.text };
        modelPath = evt.modelPath;
        capped = evt.capped;
        break;
      case "done":
        agenda = evt.agenda;
        invited = evt.invited;
        performed = evt.performed;
        modelPath = evt.modelPath;
        capped = evt.capped;
        break;
      case "error":
        errorMsg = evt.error;
        break;
      case "heartbeat":
      case "perform_start":
        break;
    }
  });

  if (errorMsg) throw new Error(errorMsg);

  const turns = [...speakTurns.filter(Boolean), ...tailTurns];
  return { ok: true, agenda, turns, synthesis, modelPath, capped, invited, performed };
}
