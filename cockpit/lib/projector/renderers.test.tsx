import { describe, it, expect } from "vitest";
import { getRenderer, RENDERERS } from "./renderers";

describe("renderer registry", () => {
  it("has renderers for v1 types", () => {
    for (const t of ["task", "text", "markdown"]) expect(RENDERERS[t]).toBeDefined();
  });
  it("falls back gracefully for unknown types", () => {
    const r = getRenderer("totally-unknown");
    expect(r).toBeDefined();
    expect(r.label).toMatch(/unsupported/i);
  });
});
