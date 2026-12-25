import { describe, it, expect } from "vitest";
import { normalizeCodeSnapshot } from "./CodeSlide";

describe("normalizeCodeSnapshot", () => {
  it("reads {lang, content}", () => {
    expect(normalizeCodeSnapshot({ lang: "ts", content: "const x = 1;" }))
      .toEqual({ lang: "ts", code: "const x = 1;", isDiff: false });
  });
  it("reads {diff}", () => {
    expect(normalizeCodeSnapshot({ diff: "- a\n+ b" }))
      .toEqual({ lang: "diff", code: "- a\n+ b", isDiff: true });
  });
  it("tolerates a bare string", () => {
    expect(normalizeCodeSnapshot("plain")).toEqual({ lang: "text", code: "plain", isDiff: false });
  });
});
