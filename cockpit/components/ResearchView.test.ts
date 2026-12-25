import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { researchingLabel } from "./ResearchView";

// (a) - the in-progress placeholder must name the actual agent handling the
// research, not a hardcoded "Hermes", and must fall back to a neutral label
// when the agent is unknown.
test("researchingLabel uses the passed agent, capitalized", () => {
  expect(researchingLabel("hermes")).toBe("Hermes is researching…");
  expect(researchingLabel("athena")).toBe("Athena is researching…");
  expect(researchingLabel("hephaestus")).toBe("Hephaestus is researching…");
});

test("researchingLabel falls back to a neutral label, never 'Hermes', when the agent is unknown", () => {
  expect(researchingLabel(undefined)).toBe("Researching…");
  expect(researchingLabel(null)).toBe("Researching…");
  expect(researchingLabel("")).toBe("Researching…");
  expect(researchingLabel(undefined)).not.toContain("Hermes");
});

// (b) - a freshly-saved report must show up without waiting for a remount.
// There's no jsdom/testing-library in this repo's test setup (all existing
// component-adjacent tests are source/logic level), so this asserts the
// mechanism directly against the source: fetchLog is invoked from inside the
// fetchData poll body (which already runs on the existing setInterval), and
// no second timer was introduced to do it.
const source = readFileSync(
  path.resolve(__dirname, "./ResearchView.tsx"),
  "utf8"
);

test("fetchData's poll body calls fetchLog() so the archive refreshes live", () => {
  const start = source.indexOf("const fetchData = useCallback(async () => {");
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf("}, [fetchLog]);", start);
  expect(end).toBeGreaterThan(start);
  const body = source.slice(start, end);
  expect(body).toMatch(/\bfetchLog\(\);/);
});

test("no second timer was added for the archive refresh - the existing setInterval(fetchData, 4000) does double duty", () => {
  // three pre-existing pollers: fetchData (transcript+agents), fetchHermesPane,
  // syncFollowups. Wiring fetchLog into fetchData's poll must not add a 4th.
  const setIntervalCalls = source.match(/setInterval\(/g) ?? [];
  expect(setIntervalCalls.length).toBe(3);

  // the old mount-only "useEffect(() => { fetchLog(); }, [fetchLog]);" is gone.
  expect(source).not.toMatch(/useEffect\(\(\) => \{\s*fetchLog\(\);\s*\}, \[fetchLog\]\);/);
});
