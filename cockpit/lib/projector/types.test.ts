import { describe, it, expect } from "vitest";
import { SLIDE_TYPES, isValidSlideType } from "./types";

describe("slide types", () => {
  it("includes the v1 content types", () => {
    for (const t of ["task", "markdown", "code", "image", "video", "audio", "link", "pdf", "plan", "text"])
      expect(SLIDE_TYPES).toContain(t);
  });
  it("validates membership", () => {
    expect(isValidSlideType("code")).toBe(true);
    expect(isValidSlideType("nope")).toBe(false);
  });
});
