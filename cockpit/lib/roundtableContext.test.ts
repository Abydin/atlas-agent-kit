// lib/roundtableContext.test.ts
import { describe, it, expect } from "vitest";
import { selectTopicContext } from "./roundtableContext";

describe("selectTopicContext", () => {
  it("board source injects the board and passes project notes through", () => {
    const c = selectTopicContext({ source: "board", projectContext: "notes" });
    expect(c.injectBoard).toBe(true);
    expect(c.contextText).toBe("notes");
  });

  it("idea source anchors to neither board nor notes", () => {
    const c = selectTopicContext({ source: "idea", projectContext: "notes" });
    expect(c.injectBoard).toBe(false);
    expect(c.contextText).toBe("");
  });

  it("pasted source discusses the pasted material, not the board", () => {
    const c = selectTopicContext({ source: "pasted", projectContext: "a spec paragraph" });
    expect(c.injectBoard).toBe(false);
    expect(c.contextText).toBe("a spec paragraph");
  });

  it("defaults missing projectContext to an empty string", () => {
    expect(selectTopicContext({ source: "board" }).contextText).toBe("");
    expect(selectTopicContext({ source: "pasted" }).contextText).toBe("");
  });
});
