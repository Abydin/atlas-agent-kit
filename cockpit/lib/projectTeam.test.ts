import { expect, test } from "vitest";
import { computeTeam } from "./projectTeam";

test("team is the distinct set of agents assigned to the project's tasks", () => {
  const { team } = computeTeam([
    { agent: "hephaestus" },
    { agent: "athena" },
    { agent: "hephaestus" },
    { agent: null },
  ]);
  expect([...team].sort()).toEqual(["athena", "hephaestus"]);
});

test("lead is the agent assigned to the most tasks", () => {
  const { lead } = computeTeam([
    { agent: "hephaestus" },
    { agent: "athena" },
    { agent: "hephaestus" },
  ]);
  expect(lead).toBe("hephaestus");
});

test("ties break alphabetically for a stable, non-arbitrary lead", () => {
  const { lead } = computeTeam([{ agent: "hermes" }, { agent: "athena" }]);
  expect(lead).toBe("athena");
});

test("no tasks with an agent => empty team, null lead (honest empty, not fabricated)", () => {
  const result = computeTeam([{ agent: null }, { agent: null }]);
  expect(result.team).toEqual([]);
  expect(result.lead).toBeNull();
});

test("empty task list => empty team, null lead", () => {
  expect(computeTeam([])).toEqual({ team: [], lead: null });
});
