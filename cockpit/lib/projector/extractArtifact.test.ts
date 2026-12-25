import { describe, it, expect, test } from "vitest";
import { extractArtifact, extractInvites } from "./extractArtifact";

describe("extractArtifact", () => {
  it("pulls a fenced code block into a code slide", () => {
    const r = extractArtifact("Here it is:\n```ts\nconst x = 1;\n```");
    expect(r.slide?.type).toBe("code");
    expect((r.slide?.snapshot as { content: string }).content).toBe("const x = 1;");
  });
  it("turns a bare image url into an image slide", () => {
    const r = extractArtifact("see https://x/y.png");
    expect(r.slide?.type).toBe("image");
  });
  it("honors an explicit ::present marker over heuristics", () => {
    const r = extractArtifact("blah ::present{type=link ref=https://a.com} ```ts\nx\n```");
    expect(r.slide?.type).toBe("link");
    expect(r.cleanedText).not.toContain("::present");
  });
  it("parses ::annotate line markers", () => {
    const r = extractArtifact("bug here ::annotate{circle line=42}");
    expect(r.annotations[0]).toMatchObject({ tool: "ellipse", anchor: { kind: "line", line: 42 } });
    expect(r.cleanedText).not.toContain("::annotate");
  });
  it("returns null slide when there is no artifact", () => {
    expect(extractArtifact("just talking").slide).toBeNull();
  });
  it("handles a marker-only reply: slide null, annotation kept, text emptied", () => {
    const r = extractArtifact("::annotate{circle line=3}");
    expect(r.slide).toBeNull();
    expect(r.annotations[0]).toMatchObject({ tool: "ellipse", anchor: { kind: "line", line: 3 } });
    expect(r.cleanedText).toBe("");
  });
  it("classifies a YouTube URL as video", () => {
    const r = extractArtifact("check https://www.youtube.com/watch?v=abc123");
    expect(r.slide?.type).toBe("video");
  });
  it("classifies a .pdf URL as pdf", () => {
    const r = extractArtifact("see https://x/y.pdf");
    expect(r.slide?.type).toBe("pdf");
  });
  it("keeps type code when a fenced code block contains a url", () => {
    const r = extractArtifact("```ts\nconst u = 'https://x/y.png';\n```");
    expect(r.slide?.type).toBe("code");
  });
  it("maps ::annotate box to rect", () => {
    const r = extractArtifact("::annotate{box=5}");
    expect(r.annotations[0]).toMatchObject({ tool: "rect", anchor: { kind: "line", line: 5 } });
  });
  it("maps ::annotate arrow to arrow", () => {
    const r = extractArtifact("::annotate{arrow=7}");
    expect(r.annotations[0]).toMatchObject({ tool: "arrow", anchor: { kind: "line", line: 7 } });
  });
});

const AGENTS = ["athena", "ares", "hephaestus", "hermes", "atlas"] as const;

test("extractInvites: parses a valid perform invite and strips the marker", () => {
  const { invites, cleanedText } = extractInvites(
    'We should check the auth layer. ::invite{agent=ares reason="threat-model the token flow" mode=perform}',
    AGENTS,
  );
  expect(invites).toEqual([
    { agent: "ares", reason: "threat-model the token flow", mode: "perform" },
  ]);
  expect(cleanedText).toBe("We should check the auth layer.");
});

test("extractInvites: defaults mode to speak and reason to empty", () => {
  const { invites } = extractInvites("::invite{agent=hermes}", AGENTS);
  expect(invites).toEqual([{ agent: "hermes", reason: "", mode: "speak" }]);
});

test("extractInvites: drops an unknown agent", () => {
  const { invites, cleanedText } = extractInvites("hi ::invite{agent=zeus mode=perform}", AGENTS);
  expect(invites).toEqual([]);
  expect(cleanedText).toBe("hi");
});

test("extractInvites: refuses to summon atlas (the facilitator)", () => {
  const { invites } = extractInvites("::invite{agent=atlas mode=perform}", AGENTS);
  expect(invites).toEqual([]);
});

test("extractInvites: an unknown mode value falls back to speak", () => {
  const { invites } = extractInvites("::invite{agent=athena mode=shout}", AGENTS);
  expect(invites[0].mode).toBe("speak");
});

test("extractInvites: no marker leaves text unchanged and returns no invites", () => {
  const { invites, cleanedText } = extractInvites("just an opinion, no summons", AGENTS);
  expect(invites).toEqual([]);
  expect(cleanedText).toBe("just an opinion, no summons");
});

test("extractInvites: multiple markers, mixed validity", () => {
  const { invites } = extractInvites(
    "::invite{agent=athena mode=speak} then ::invite{agent=nobody} then ::invite{agent=hephaestus mode=perform}",
    AGENTS,
  );
  expect(invites.map((i) => i.agent)).toEqual(["athena", "hephaestus"]);
});
