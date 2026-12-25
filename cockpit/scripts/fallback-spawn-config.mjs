#!/usr/bin/env node
/**
 * fallback-spawn-config.mjs - one-shot spawn-config emitter for the failover
 * fallback Atlas cycle (t-245 S2 / t-253, design §4.2).
 *
 * Called by scripts/atlas_supervisor.py::_spawn_cycle. Emits ONE JSON object
 * on stdout:
 *   { settingsPath, mcpConfigPath, env, args, provider, model }
 *
 * All fence assembly happens HERE, through the EXISTING chokepoints - the
 * Python supervisor never hand-assembles fences:
 *   - resolveGodRoute("atlas")            → provider/model/env (OpenRouter
 *     ANTHROPIC_BASE_URL + AUTH_TOKEN, ANTHROPIC_API_KEY cleared)
 *   - resolveFallbackAtlasSettingsPath()  → generated read-only settings file
 *     (buildFallbackAtlasSettings: cappedReadOnly baseline + the two harness
 *     helpers; corrected t-248 deny set)
 *   - resolveGodMcpConfigPath("atlas")    → generated strict MCP config
 *     (codegraph + context7 stdio only; ambient connectors physically absent)
 *
 * FAIL-CLOSED contract: ANY throw → nonzero exit, nothing on stdout → the
 * supervisor aborts the spawn. Specifically refused:
 *   - provider "claude" (not capped, or routing changed): the fallback must
 *     NEVER run on the primary Claude path - that would be an unfenced
 *     orchestrator on the subscription;
 *   - openrouter with an empty auth token (no key → the spawn would fall
 *     through to whatever ambient creds exist).
 *
 * SECRETS: stdout carries ANTHROPIC_AUTH_TOKEN for the child env. The
 * supervisor consumes it in-memory and must never write this JSON to a log.
 *
 * Env honored (test isolation, same as the cockpit itself): ATLAS_HOME,
 * GOD_SETTINGS, GOD_SETTINGS_GEN_DIR.
 */
import { register } from "node:module";

register(new URL("./ts-loader.mjs", import.meta.url));

try {
  const { resolveGodRoute } = await import("@/lib/modelRouting");
  const { resolveFallbackAtlasSettingsPath, resolveGodMcpConfigPath } =
    await import("@/lib/bridge");

  // May throw DeferredGodError / ParkedGodError - both mean "do not spawn",
  // which is exactly the fail-closed exit below.
  const route = resolveGodRoute("atlas");

  if (route.provider === "claude") {
    throw new Error(
      "route for atlas resolved to provider 'claude' - not capped (or routing changed); " +
        "refusing to emit a fallback spawn config (the fallback must never run on the primary)",
    );
  }
  if (route.provider === "openrouter" && !route.env.ANTHROPIC_AUTH_TOKEN) {
    throw new Error(
      "openrouter route has an empty ANTHROPIC_AUTH_TOKEN (missing OPENROUTER_API_KEY) - refusing",
    );
  }

  const settingsPath = resolveFallbackAtlasSettingsPath(); // throws if fallbackAtlas block absent
  const mcpConfigPath = resolveGodMcpConfigPath("atlas");

  process.stdout.write(
    JSON.stringify({
      settingsPath,
      mcpConfigPath,
      env: route.env,
      args: route.args,
      provider: route.provider,
      model: route.model ?? null,
    }) + "\n",
  );
} catch (err) {
  process.stderr.write(`fallback-spawn-config: FAIL-CLOSED: ${err?.message ?? err}\n`);
  process.exit(1);
}
