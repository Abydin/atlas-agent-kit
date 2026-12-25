import { expect, test } from "vitest";
import { normalizeLine } from "./events";

test("parses a 'you' line", () => {
  const e = normalizeLine('{"ts":"2026-06-11T06:47:56.166Z","session":"fb6578b7","kind":"you","tool":"","summary":"hi"}');
  expect(e).toMatchObject({ kind: "you", summary: "hi", session: "fb6578b7" });
  expect(e!.isDispatch).toBe(false);
});

test("flags Agent/Task tool events as dispatches", () => {
  const e = normalizeLine('{"ts":"2026-06-12T10:00:00Z","session":"a1","kind":"tool","tool":"Agent","summary":"have hermes research X"}');
  expect(e!.kind).toBe("tool");
  expect(e!.isDispatch).toBe(true);
});

test("returns null for a corrupt or empty line (skip, not crash)", () => {
  expect(normalizeLine("not json")).toBeNull();
  expect(normalizeLine("")).toBeNull();
});
