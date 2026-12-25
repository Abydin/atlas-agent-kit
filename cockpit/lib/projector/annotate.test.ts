import { describe, it, expect } from "vitest";
import { toNorm, toPixel } from "./annotate";

describe("coordinate mapping", () => {
  const box = { width: 200, height: 100 };
  it("normalizes pixel → 0..1", () => {
    expect(toNorm(box, { x: 100, y: 50 })).toEqual([0.5, 0.5]);
  });
  it("round-trips", () => {
    expect(toPixel(box, toNorm(box, { x: 40, y: 20 }))).toEqual({ x: 40, y: 20 });
  });
  it("handles a zero-size box without dividing by zero", () => {
    expect(toNorm({ width: 0, height: 0 }, { x: 10, y: 10 })).toEqual([0, 0]);
  });
});
