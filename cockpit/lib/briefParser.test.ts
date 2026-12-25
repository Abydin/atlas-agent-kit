import { describe, it, expect } from "vitest";
import { parseBriefDays, parseChecklistLine, isOverdueLine } from "./briefParser";

const SAMPLE = `[Wed Jun 10 11:21:59 WAT 2026] --- brief ---
Wed, Jun 10 2026 · 11:21 AM

1. First item for the morning.
2. Second item.

OVERDUE: ExampleMobile checkpoint (2 days late).
[gen_brief routed to openrouter-free (free-web) - capped + $0 -> free-web]
[Wed Jun 10 20:48:37 WAT 2026] --- brief ---
Wednesday 10 Jun 2026

1. Evening re-run item.

OVERDUE: ExampleMobile Day-30 checkpoint (was due 6/8).
[gen_brief routed to openrouter-free (free-web) - capped + $0 -> free-web]
[Thu Jun 11 07:00:16 WAT 2026] --- brief ---
Thursday 2026-06-11
- [ ] unchecked task
- [x] checked task
1. Some other item.
`;

describe("parseBriefDays", () => {
  it("groups multiple entries under the same day", () => {
    const days = parseBriefDays(SAMPLE);
    expect(days).toHaveLength(2);
    // newest day first
    expect(days[0].label).toContain("Jun 11");
    expect(days[1].label).toContain("Jun 10");
    expect(days[1].entries).toHaveLength(2);
    expect(days[0].entries).toHaveLength(1);
  });

  it("keeps entries within a day in chronological (file) order", () => {
    const days = parseBriefDays(SAMPLE);
    const jun10 = days.find((d) => d.label.includes("Jun 10"))!;
    expect(jun10.entries[0].time).toBe("11:21:59");
    expect(jun10.entries[1].time).toBe("20:48:37");
  });

  it("captures each entry's body between its header and the next", () => {
    const days = parseBriefDays(SAMPLE);
    const jun11 = days.find((d) => d.label.includes("Jun 11"))!;
    expect(jun11.entries[0].body).toContain("- [ ] unchecked task");
    expect(jun11.entries[0].body).toContain("- [x] checked task");
  });

  it("returns [] for degenerate input with no header line - caller falls back to raw", () => {
    expect(parseBriefDays("")).toEqual([]);
    expect(parseBriefDays("just some free text\nno headers here at all")).toEqual([]);
    expect(parseBriefDays("[error moonshotai/kimi-k2.6:free: connection failed]")).toEqual([]);
  });
});

describe("parseChecklistLine", () => {
  it("parses an unchecked line", () => {
    expect(parseChecklistLine("- [ ] do the thing")).toEqual({ checked: false, text: "do the thing" });
  });

  it("parses a checked line (lower and upper case x)", () => {
    expect(parseChecklistLine("- [x] done")).toEqual({ checked: true, text: "done" });
    expect(parseChecklistLine("- [X] done")).toEqual({ checked: true, text: "done" });
  });

  it("returns null for a non-checklist line", () => {
    expect(parseChecklistLine("1. a numbered item")).toBeNull();
    expect(parseChecklistLine("OVERDUE: something")).toBeNull();
  });
});

describe("isOverdueLine", () => {
  it("flags a line starting with OVERDUE:", () => {
    expect(isOverdueLine("OVERDUE: ExampleMobile checkpoint (2 days late).")).toBe(true);
    expect(isOverdueLine("  OVERDUE: leading whitespace")).toBe(true);
  });

  it("is false for other lines", () => {
    expect(isOverdueLine("1. Regular item")).toBe(false);
    expect(isOverdueLine("Not overdue: fine")).toBe(false);
  });
});
