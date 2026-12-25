import path from "node:path";
import { readFileSync } from "node:fs";
import { paths } from "@/lib/paths";
import { readReports, type Report, type ReportCategory, type ReportKind } from "@/lib/reports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Three SYSTEM sources (unchanged behavior, now shaped as Report records -
// design §1/§7: "one schema, one API, seed records for the system voice").
const SYSTEM_SOURCES: {
  id: string;
  title: string;
  path: string;
  category: ReportCategory;
  kind: ReportKind;
  cap?: number;
}[] = [
  // brief is an append-only log (latest at the bottom) - show a generous recent slice
  { id: "brief", title: "Morning brief", path: paths.brief, category: "system", kind: "log", cap: 20000 },
  { id: "rulings", title: "Rulings", path: paths.rulings, category: "system", kind: "markdown" },
  { id: "watch", title: "Watch state", path: paths.watchState, category: "system", kind: "json" },
];

/** Keep the last `cap` bytes but trim the leading partial line so it never starts mid-sentence. */
function tail(body: string, cap?: number): string {
  if (!cap || body.length <= cap) return body;
  const sliced = body.slice(-cap);
  const nl = sliced.indexOf("\n");
  return nl > -1 ? sliced.slice(nl + 1) : sliced;
}

/** The three system seeds - read live on every request, same as the pre-t-134 behavior. */
function systemReports(): Report[] {
  return SYSTEM_SOURCES.map((s) => {
    let body = "";
    try {
      body = tail(readFileSync(s.path, "utf-8").trimEnd(), s.cap);
    } catch {
      body = "_(not available)_";
    }
    return {
      id: s.id,
      taskId: null,
      dispatchId: null,
      agent: "atlas",
      title: s.title,
      category: s.category,
      kind: s.kind,
      status: "system",
      date: new Date().toISOString(),
      excerpt: body.slice(0, 200).replace(/\s+/g, " ").trim(),
      body,
    } satisfies Report;
  });
}

/** Resolve `bodyPath` (repo-relative) into inline `body` for the list response - the Reports
 * page renders bodies eagerly, so Phase A keeps one round trip rather than adding a lazy
 * detail endpoint (deferred; see docs/agent-lifecycle-report-design.md §7). */
function resolveBodyPath(rec: Report): Report {
  if (!rec.bodyPath || rec.body !== undefined) return rec;
  try {
    const abs = rec.bodyPath.startsWith("/")
      ? rec.bodyPath
      : `${process.env.ATLAS_HOME || path.resolve(process.cwd(), "..")}/${rec.bodyPath}`;
    return { ...rec, body: readFileSync(abs, "utf-8") };
  } catch {
    return { ...rec, body: `_(bodyPath "${rec.bodyPath}" not available)_` };
  }
}

export async function GET() {
  const agentReports = readReports().map(resolveBodyPath);
  const reports = [...systemReports(), ...agentReports].sort(
    (a, b) => Date.parse(b.date) - Date.parse(a.date)
  );
  return Response.json({ reports });
}
