import { describe, it, expect } from "vitest";
import { resolveAssetSrc } from "./ImageSlide";

describe("resolveAssetSrc", () => {
  it("passes through http and data URIs", () => {
    expect(resolveAssetSrc("https://x/y.png")).toBe("https://x/y.png");
    expect(resolveAssetSrc("data:image/png;base64,AAA")).toBe("data:image/png;base64,AAA");
  });
  it("routes a bare asset path through the asset API", () => {
    expect(resolveAssetSrc("s-1/frame.png")).toBe("/api/projector-assets/s-1/frame.png");
  });
});
