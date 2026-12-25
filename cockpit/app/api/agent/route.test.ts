import { describe, it, expect } from "vitest";
import { GET } from "./route";

const call = (q: string) => GET(new Request(`http://localhost/api/agent?name=${q}`));

describe("GET /api/agent name validation", () => {
  it("400s on a missing name", async () => {
    expect((await GET(new Request("http://localhost/api/agent"))).status).toBe(400);
  });
  it.each(["..%2f..%2f", "..%2f..%2fetc", "a%2fb", "%2e%2e", "-x", "Bad Name", "a.b", "x%00"])(
    "400s on traversal-ish name %s",
    async (q) => {
      expect((await call(q)).status).toBe(400);
    },
  );
  it("accepts a plain slug", async () => {
    const res = await call("hephaestus");
    expect(res.status).not.toBe(400);
  });
});
