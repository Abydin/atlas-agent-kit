import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:fs", () => ({
  readFileSync: vi.fn(),
}));

vi.mock("@/lib/paths", () => ({
  paths: { agentResults: "/fake/agent_results" },
}));

import { readFileSync } from "node:fs";

function mockResult(id: string, content: string) {
  (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((p: string) => {
    if (p === `/fake/agent_results/${id}.json`) return content;
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  });
}

describe("GET /api/reports/dispatches/[dispatchId]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the parsed agent_results deliverable when it exists", async () => {
    mockResult(
      "d-1",
      JSON.stringify({ dispatchId: "d-1", agent: "hermes", answer: "the answer", question: "q" })
    );
    const { GET } = await import("./route");
    const res = await GET(new Request("http://x"), { params: Promise.resolve({ dispatchId: "d-1" }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.found).toBe(true);
    expect(body.result.answer).toBe("the answer");
  });

  it("returns found:false (not a 500) when no result file exists for the dispatch", async () => {
    (readFileSync as ReturnType<typeof vi.fn>).mockImplementation(() => {
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    const { GET } = await import("./route");
    const res = await GET(new Request("http://x"), { params: Promise.resolve({ dispatchId: "d-missing" }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.found).toBe(false);
    expect(body.result).toBeNull();
  });

  it("rejects a dispatchId that isn't safe for path construction", async () => {
    const { GET } = await import("./route");
    const res = await GET(new Request("http://x"), { params: Promise.resolve({ dispatchId: "../../etc/passwd" }) });
    expect(res.status).toBe(400);
  });
});
