/**
 * Topic-source context selection (Slice 2 Sub-A, Phase 1).
 *
 * The Round Table used to ALWAYS inject the live board (scripts/roundtable_engine.py
 * `_build_real_state`), so every meeting was anchored to task state even when the
 * topic was a raw new idea or a pasted document. This helper makes injection
 * topic-driven: only a "board" meeting pulls the board; an "idea" meeting anchors
 * to nothing but the topic; a "pasted" meeting anchors to the pasted material.
 */

export type TopicSource = "board" | "idea" | "pasted";

export interface TopicContext {
  /** Whether the engine should inject the live board/task state (its `inject_board` flag). */
  injectBoard: boolean;
  /** Extra context text to feed the round as projectContext (pasted material or notes). */
  contextText: string;
}

export function selectTopicContext(input: {
  source: TopicSource;
  projectContext?: string;
}): TopicContext {
  const notes = input.projectContext ?? "";
  switch (input.source) {
    case "board":
      return { injectBoard: true, contextText: notes };
    case "pasted":
      return { injectBoard: false, contextText: notes };
    case "idea":
    default:
      return { injectBoard: false, contextText: "" };
  }
}
