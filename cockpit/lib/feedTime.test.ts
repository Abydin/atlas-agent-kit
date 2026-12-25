import { expect, test } from "vitest";
import { hashText, stableEventId, relativeTime } from "./feedTime";

test("hashText is stable: same text -> same hash", () => {
  expect(hashText("hello world")).toBe(hashText("hello world"));
});

test("hashText differs for different text", () => {
  expect(hashText("a")).not.toBe(hashText("b"));
});

test("stableEventId is stable for identical inputs", () => {
  const a = stableEventId("agent-hermes", "agent", "Read(foo.ts)");
  const b = stableEventId("agent-hermes", "agent", "Read(foo.ts)");
  expect(a).toBe(b);
});

test("stableEventId varies by session, role, and text", () => {
  const base = stableEventId("agent-hermes", "agent", "Read(foo.ts)");
  expect(stableEventId("agent-athena", "agent", "Read(foo.ts)")).not.toBe(base);
  expect(stableEventId("agent-hermes", "user", "Read(foo.ts)")).not.toBe(base);
  expect(stableEventId("agent-hermes", "agent", "Read(bar.ts)")).not.toBe(base);
});

test("relativeTime buckets", () => {
  const now = Date.now();
  const at = (ms: number) => new Date(now - ms).toISOString();
  expect(relativeTime(at(10_000), now)).toBe("now"); // 10s
  expect(relativeTime(at(5 * 60_000), now)).toBe("5m"); // 5m
  expect(relativeTime(at(3 * 3_600_000), now)).toBe("3h"); // 3h
  expect(relativeTime(at(2 * 86_400_000), now)).toBe("2d"); // 2d
});

test("relativeTime returns 'now' for invalid/empty ts", () => {
  expect(relativeTime("", Date.now())).toBe("now");
  expect(relativeTime("not-a-date", Date.now())).toBe("now");
});
