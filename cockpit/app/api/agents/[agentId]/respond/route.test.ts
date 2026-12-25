import { describe, it, expect, vi, beforeEach } from "vitest";

// t-278: the choice validator was capped at a single digit (`/^[1-9]$/`), 400ing
// any option index >= 10 even though detectPrompt's own option regex (bridge.ts,
// see bridge.test.ts's 12-option case) has always parsed double digits fine. A
// prompt with 10+ options (e.g. a long "don't ask again for X" menu) could never
// have its 10th/11th/12th option chosen through this route.

const answerPrompt = vi.fn(async () => true);

vi.mock("@/lib/bridge", () => ({
  answerPrompt: (...args: unknown[]) => answerPrompt(...args),
  sessionNameFor: (agentId: string | null) => (agentId ? `agent-${agentId}` : "atlas"),
}));

import { POST } from "./route";

function post(choice: unknown, agentId = "hermes") {
  return POST(
    new Request("http://localhost/x", {
      method: "POST",
      body: JSON.stringify({ choice }),
    }),
    { params: Promise.resolve({ agentId }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  answerPrompt.mockResolvedValue(true);
});

describe("POST /api/agents/[agentId]/respond choice validation (t-278)", () => {
  it("accepts single-digit options 1-9 as before", async () => {
    const res = await post("9");
    expect(res.status).toBe(200);
    expect(answerPrompt).toHaveBeenCalledWith("agent-hermes", "9");
  });

  it("accepts double-digit options 10, 11, 12 on a >9-option menu", async () => {
    for (const choice of ["10", "11", "12"]) {
      answerPrompt.mockClear();
      const res = await post(choice);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(answerPrompt).toHaveBeenCalledWith("agent-hermes", choice);
    }
  });

  it("rejects 0, negative, non-numeric, and leading-zero junk with 400", async () => {
    for (const choice of ["0", "-1", "abc", "01", ""]) {
      const res = await post(choice);
      expect(res.status).toBe(400);
      expect(answerPrompt).not.toHaveBeenCalled();
    }
  });
});
