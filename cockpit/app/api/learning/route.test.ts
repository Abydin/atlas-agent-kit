import { describe, it, expect } from "vitest";
import { AGENT_NAME_RE } from "@/lib/agentForge";

describe("learning route agent directory filter", () => {
  it("only plain slugs pass the shared regex", () => {
    for (const ok of ["hephaestus", "a-b", "x1"]) expect(AGENT_NAME_RE.test(ok)).toBe(true);
    for (const bad of ["..", "../x", "-a", "A", "a b", ".hidden"]) expect(AGENT_NAME_RE.test(bad)).toBe(false);
  });
});
