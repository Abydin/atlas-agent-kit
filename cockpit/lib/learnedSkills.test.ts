import { expect, test } from "vitest";
import { parseLearnedMd } from "./learnedSkills";

const DISTILLED_FIXTURE = `# Hephaestus - learned skills

**SELF-CHECK before declaring done:** confirm you ran the tests.

> Distilled patterns from task completion cycles. Task-dated raw entries archived to Recent raw lessons (undigested) section.


## Distilled skills

### Pattern one
Do the thing carefully.

### Pattern two
Do the other thing.


## Recent raw lessons (undigested)

(This section is a holding area for new task-dated entries appended by the Slice-5 learning loop. Mnemosyne periodically folds these into "Distilled skills" above.)

---

## PLAYBOOK - Hephaestus: build + code

\`\`\`
TRIGGER - do the build.
INPUTS  - a spec.
\`\`\`
`;

const DISTILLED_WITH_ENTRIES = `# Apollo - learned skills

> Distilled patterns from task completion cycles. Task-dated raw entries archived to Recent raw lessons (undigested) section.


## Distilled skills

None distilled yet.


## Recent raw lessons (undigested)

(Holding area comment.)
## 2026-07-01 · Fix the funnel query
- Always state the sample size before interpreting.

---

## PLAYBOOK - Apollo: analytics + insight

\`\`\`
TRIGGER - analytics question.
\`\`\`
`;

const LEGACY_FIXTURE = `# Somegod - learned skills

> Auto-distilled from completed tasks by the Slice-5 learning loop (local model, $0). Newest first.

## 2026-06-01 · Fix the widget
- Always check the widget state before rendering.

## 2026-05-30 · Ship the thing
- Ship it carefully.
`;

test("parses distilled skills into title/body pairs", () => {
  const parsed = parseLearnedMd(DISTILLED_FIXTURE);
  expect(parsed.distilledFormat).toBe(true);
  expect(parsed.distilled).toEqual([
    { title: "Pattern one", body: "Do the thing carefully." },
    { title: "Pattern two", body: "Do the other thing." },
  ]);
});

test("recent raw lessons is empty when only the comment is present", () => {
  const parsed = parseLearnedMd(DISTILLED_FIXTURE);
  expect(parsed.recentLessons).toEqual([]);
});

test("extracts the playbook fenced block", () => {
  const parsed = parseLearnedMd(DISTILLED_FIXTURE);
  expect(parsed.playbook).toContain("TRIGGER - do the build.");
  expect(parsed.playbook).not.toContain("## PLAYBOOK");
});

test("'None distilled yet.' placeholder yields zero distilled skills", () => {
  const parsed = parseLearnedMd(DISTILLED_WITH_ENTRIES);
  expect(parsed.distilled).toEqual([]);
});

test("parses a dated entry out of Recent raw lessons without bleeding into PLAYBOOK", () => {
  const parsed = parseLearnedMd(DISTILLED_WITH_ENTRIES);
  expect(parsed.recentLessons).toEqual([
    {
      date: "2026-07-01",
      task: "Fix the funnel query",
      lesson: "- Always state the sample size before interpreting.",
    },
  ]);
  expect(parsed.playbook).not.toContain("---");
});

test("falls back to legacy flat parsing when no section headers exist", () => {
  const parsed = parseLearnedMd(LEGACY_FIXTURE);
  expect(parsed.distilledFormat).toBe(false);
  expect(parsed.distilled).toEqual([]);
  expect(parsed.recentLessons).toEqual([]);
  expect(parsed.legacyLessons).toEqual([
    { date: "2026-06-01", task: "Fix the widget", lesson: "- Always check the widget state before rendering." },
    { date: "2026-05-30", task: "Ship the thing", lesson: "- Ship it carefully." },
  ]);
});

test("empty file does not crash", () => {
  const parsed = parseLearnedMd("");
  expect(parsed.distilledFormat).toBe(false);
  expect(parsed.legacyLessons).toEqual([]);
});
