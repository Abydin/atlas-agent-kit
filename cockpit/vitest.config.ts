import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
  test: {
    environment: "node",
    // lib/alerts.ts reads ATLAS_NTFY_TOPIC from the real env with no hardcoded
    // fallback (t: ntfy topic rotation) -- tests need a value so deliverNtfy's
    // null gate doesn't short-circuit before the mocked curl ever runs. This is
    // a fake test-only value, never the real topic.
    env: {
      ATLAS_NTFY_TOPIC: "test-topic-not-real",
    },
  },
});
