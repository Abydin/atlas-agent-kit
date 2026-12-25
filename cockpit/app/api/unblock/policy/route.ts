import { execFileClean } from "@/lib/childEnv";
import { paths } from "@/lib/paths";
import { readJsonStore } from "@/lib/jsonStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const run = execFileClean;

/**
 * t-300: read-only viewer for the agent-blocker auto-answer policy so the user
 * can review config/unblock_policy.json + the armed state BEFORE arming it
 * (flipping runtime.json's unblock_enabled and loading the launchd plist).
 * This route only reads - no PATCH/POST here. Editing the policy stays a
 * file/CLI action; see docs/agent-escalation-and-always-on-t297.md §3.
 */

type UnblockPolicyFile = {
  allow?: unknown;
  deny?: unknown;
  [key: string]: unknown;
};

type RuntimeConfig = {
  unblock_enabled?: unknown;
  unblock_auto_answer?: unknown;
  [key: string]: unknown;
};

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string");
}

/**
 * Best-effort check for whether com.atlas.unblock is loaded in launchctl.
 * Returns null (not false) on any failure so the UI can distinguish
 * "confirmed not loaded" from "couldn't check" rather than reporting a
 * false negative.
 */
async function isPlistLoaded(): Promise<boolean | null> {
  try {
    const { stdout } = await run("/bin/launchctl", ["list"], { timeout: 4000 });
    return stdout.split("\n").some((line) => line.includes("com.atlas.unblock"));
  } catch {
    return null;
  }
}

export async function GET(): Promise<Response> {
  let policy: UnblockPolicyFile;
  try {
    policy = readJsonStore<UnblockPolicyFile>(paths.unblockPolicy, { allow: [], deny: [] });
  } catch (err) {
    console.error("[api/unblock/policy] read failed:", err);
    return Response.json({ error: "unblock_policy.json is corrupted" }, { status: 500 });
  }

  const runtimeConfig = readJsonStore<RuntimeConfig>(paths.runtime, {
    unblock_enabled: false,
    unblock_auto_answer: false,
  });

  const plistLoaded = await isPlistLoaded();

  return Response.json({
    allow: asStringList(policy.allow),
    deny: asStringList(policy.deny),
    enabled: Boolean(runtimeConfig.unblock_enabled),
    autoAnswer: Boolean(runtimeConfig.unblock_auto_answer),
    plistLoaded,
  });
}
