import { describe, it, expect } from "vitest";
import { matchesConfirmation } from "./confirmGate";

/**
 * t-130: the CREATE and DELETE confirm gates both unlock only on an exact
 * (case/whitespace-insensitive) name match. Wrong name, partial name, empty
 * input all stay locked.
 */
describe("matchesConfirmation", () => {
  it("matches the exact name", () => {
    expect(matchesConfirmation("Testbot", "Testbot")).toBe(true);
  });

  it("is case-insensitive", () => {
    expect(matchesConfirmation("testbot", "Testbot")).toBe(true);
    expect(matchesConfirmation("TESTBOT", "Testbot")).toBe(true);
  });

  it("ignores surrounding whitespace", () => {
    expect(matchesConfirmation("  Testbot  ", "Testbot")).toBe(true);
  });

  it("rejects a partial or wrong name", () => {
    expect(matchesConfirmation("Test", "Testbot")).toBe(false);
    expect(matchesConfirmation("Otherbot", "Testbot")).toBe(false);
  });

  it("rejects empty input", () => {
    expect(matchesConfirmation("", "Testbot")).toBe(false);
  });
});
