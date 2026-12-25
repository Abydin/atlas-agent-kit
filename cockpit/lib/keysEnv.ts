import fs from "node:fs";
import { paths } from "@/lib/paths";

/**
 * keysEnv - the ONE reader for config/keys.env (t-223, extracted from
 * modelRouting.readOpenRouterKey so the publish pipeline and the model router
 * share a single parser instead of growing regex forks).
 *
 * keys.env is a shell-sourced `export KEY="value"` file (see
 * config/keys.env.example), NOT plain dotenv - so this is a targeted
 * line-parser, not a general env loader. Fail-closed and non-throwing:
 * a missing/unreadable file, a missing name, or an empty value all simply
 * OMIT that name from the result - callers decide whether that's fatal
 * (the publish route turns it into a 403 needs-setup naming the KEYS only,
 * never values).
 *
 * SECRETS HYGIENE: values returned here are credentials. They must never be
 * echoed into responses, intents, alerts, or logs - see the executeError
 * sanitizer in app/api/approvals/publish/route.ts.
 */
export function readKeysEnv(names: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (names.length === 0) return out;

  let content: string;
  try {
    content = fs.readFileSync(paths.keysEnv, "utf-8");
  } catch {
    return out; // missing/unreadable file = no creds, caller fails closed
  }

  const wanted = new Set(names);
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    // `export NAME = value` | `NAME=value` - NAME anchored so FOO_KEY never
    // matches a lookup for KEY (word boundary via exact-name capture).
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m || !wanted.has(m[1])) continue;
    let value = m[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1).trim();
    }
    if (value) out[m[1]] = value;
  }
  return out;
}
