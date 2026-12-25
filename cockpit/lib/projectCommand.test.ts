import { describe, it, expect } from "vitest";
import { parseProjectCommand, findTaskIdMentions } from "./projectCommand";

describe("parseProjectCommand", () => {
  it("parses a bare task id", () => {
    expect(parseProjectCommand("/project t-123")).toEqual({ type: "task", ref: "t-123" });
  });

  it("parses report:key", () => {
    expect(parseProjectCommand("/project report:brief-2026-07-02")).toEqual({
      type: "report",
      ref: "brief-2026-07-02",
    });
  });

  it("parses agent:id", () => {
    expect(parseProjectCommand("/project agent:hephaestus")).toEqual({
      type: "agent",
      ref: "hephaestus",
    });
  });

  it("parses code:snippet", () => {
    expect(parseProjectCommand("/project code:const x = 1;")).toEqual({
      type: "code",
      ref: "const x = 1;",
    });
  });

  it("parses image:url", () => {
    expect(parseProjectCommand("/project image:https://x/y.png")).toEqual({
      type: "image",
      ref: "https://x/y.png",
    });
  });

  it("parses video:url", () => {
    expect(parseProjectCommand("/project video:https://x/y.mp4")).toEqual({
      type: "video",
      ref: "https://x/y.mp4",
    });
  });

  it("parses link:url", () => {
    expect(parseProjectCommand("/project link:https://x.com")).toEqual({
      type: "link",
      ref: "https://x.com",
    });
  });

  it("parses pdf:url", () => {
    expect(parseProjectCommand("/project pdf:https://x/y.pdf")).toEqual({
      type: "pdf",
      ref: "https://x/y.pdf",
    });
  });

  it("falls back to markdown for freeform text", () => {
    expect(parseProjectCommand("/project ## Notes\nsome text")).toEqual({
      type: "markdown",
      ref: "## Notes\nsome text",
    });
  });

  it("returns null for /project with nothing after it", () => {
    expect(parseProjectCommand("/project")).toBeNull();
    expect(parseProjectCommand("/project   ")).toBeNull();
  });

  it("returns null for ordinary chat text", () => {
    expect(parseProjectCommand("what should we build next?")).toBeNull();
    expect(parseProjectCommand("mentions t-123 in passing")).toBeNull();
  });

  it("returns null for report:/agent: with empty ref", () => {
    expect(parseProjectCommand("/project report:")).toBeNull();
    expect(parseProjectCommand("/project agent:")).toBeNull();
  });
});

describe("findTaskIdMentions", () => {
  it("finds a single task id", () => {
    expect(findTaskIdMentions("let's look at t-1783004680574 next")).toEqual([
      "t-1783004680574",
    ]);
  });

  it("finds multiple distinct task ids", () => {
    expect(findTaskIdMentions("t-1 and t-2 and t-1 again")).toEqual(["t-1", "t-2"]);
  });

  it("returns empty array when no task ids present", () => {
    expect(findTaskIdMentions("no ids here")).toEqual([]);
  });
});
