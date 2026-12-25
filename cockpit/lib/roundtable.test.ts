import { expect, test } from "vitest";
import { selectAgents } from "./roundtable";

const AGENTS = [
  { name: "Hephaestus", role: "builder / coder" },
  { name: "Athena", role: "architect / reviewer" },
  { name: "Hermes", role: "researcher / scout" },
  { name: "Asclepius", role: "debugger / healer" },
  { name: "Apollo", role: "analytics / insight" },
];
const ALL = ["hephaestus", "athena", "hermes", "asclepius", "apollo"];

test("name-match: picks agent whose name appears in the message", () => {
  const result = selectAgents("Hey Athena, what do you think?", ALL, AGENTS, []);
  expect(result).toContain("athena");
});

test("role-keyword match: picks builder for a 'build' message", () => {
  const result = selectAgents("We need to build this feature", ALL, AGENTS, [], 2);
  expect(result).toContain("hephaestus");
});

test("role-keyword match: picks debugger for a 'debug' message", () => {
  const result = selectAgents("Something is broken, let's debug it", ALL, AGENTS, [], 2);
  expect(result).toContain("asclepius");
});

test("deprioritises last speaker when selecting", () => {
  // 5 agents; lastSpeakers has hephaestus last (most recent)
  // generic message - should not pick hephaestus first (deprioritised)
  const result = selectAgents("What do you all think?", ALL, AGENTS, ["hephaestus"], 2);
  expect(result[0]).not.toBe("hephaestus");
});

test("never returns more than count agents", () => {
  const result = selectAgents("Let's discuss everything", ALL, AGENTS, [], 3);
  expect(result.length).toBeLessThanOrEqual(3);
});

test("never returns agents not in participants", () => {
  const limited = ["hephaestus", "athena"];
  const result = selectAgents("Tell me about research", limited, AGENTS, [], 2);
  for (const id of result) {
    expect(limited).toContain(id);
  }
});

test("returns at least 1 agent when participants is non-empty", () => {
  const result = selectAgents("anything", ["hephaestus"], AGENTS, []);
  expect(result.length).toBeGreaterThanOrEqual(1);
});

test("count defaults to 2", () => {
  const result = selectAgents("something", ALL, AGENTS, []);
  expect(result.length).toBeLessThanOrEqual(2);
  expect(result.length).toBeGreaterThanOrEqual(1);
});
