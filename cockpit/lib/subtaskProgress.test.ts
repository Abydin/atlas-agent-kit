import { expect, test } from "vitest";
import { subtaskProgress } from "./subtaskProgress";

test("all subtasks done → 100", () => {
  expect(
    subtaskProgress(50, [
      { n: 1, desc: "a", agent: "hephaestus", done: true },
      { n: 2, desc: "b", agent: "athena", done: true },
    ])
  ).toBe(100);
});

test("no subtasks done → 0", () => {
  expect(
    subtaskProgress(50, [
      { n: 1, desc: "a", agent: "hephaestus", done: false },
      { n: 2, desc: "b", agent: "athena", done: false },
    ])
  ).toBe(0);
});

test("mixed → rounded percentage of done/total", () => {
  // 1 of 3 done → 33
  expect(
    subtaskProgress(99, [
      { n: 1, desc: "a", agent: "hephaestus", done: true },
      { n: 2, desc: "b", agent: "athena", done: false },
      { n: 3, desc: "c", agent: "hermes", done: false },
    ])
  ).toBe(33);
  // 2 of 3 done → 67
  expect(
    subtaskProgress(99, [
      { n: 1, desc: "a", agent: "hephaestus", done: true },
      { n: 2, desc: "b", agent: "athena", done: true },
      { n: 3, desc: "c", agent: "hermes", done: false },
    ])
  ).toBe(67);
});

test("no subtasks → falls back to task.progress", () => {
  expect(subtaskProgress(42, undefined)).toBe(42);
  expect(subtaskProgress(42, [])).toBe(42);
});
