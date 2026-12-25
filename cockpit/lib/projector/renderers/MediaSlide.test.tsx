// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { normalizeMediaSnapshot } from "./MediaSlide";

describe("normalizeMediaSnapshot", () => {
  it("classifies audio by extension", () => {
    expect(normalizeMediaSnapshot({ url: "https://x/a.mp3" }).kind).toBe("audio");
  });
  it("classifies other audio extensions (wav, m4a, ogg)", () => {
    for (const ext of ["wav", "m4a", "ogg"]) {
      expect(normalizeMediaSnapshot({ url: `https://x/a.${ext}` }).kind).toBe("audio");
    }
  });
  it("defaults to video and carries frames", () => {
    const r = normalizeMediaSnapshot({ url: "https://x/v.mp4", frames: ["s1/f.png"] });
    expect(r.kind).toBe("video");
    expect(r.frames).toHaveLength(1);
  });
  it("tolerates missing snapshot", () => {
    const r = normalizeMediaSnapshot(undefined);
    expect(r.url).toBe("");
    expect(r.kind).toBe("video");
    expect(r.frames).toEqual([]);
  });
});
