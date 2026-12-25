import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const CATALOG_PATH = path.join(
  process.env.ATLAS_HOME || path.resolve(process.cwd(), ".."),
  "data",
  "models-catalog.json",
);

test("models-catalog.json is valid JSON with required top-level keys", () => {
  const raw = readFileSync(CATALOG_PATH, "utf-8");
  const d = JSON.parse(raw) as {
    meta: unknown;
    models: unknown[];
    pantheon_recommendations: unknown;
  };
  expect(d).toHaveProperty("meta");
  expect(d).toHaveProperty("models");
  expect(d).toHaveProperty("pantheon_recommendations");
});

test("catalog has at least 50 models", () => {
  const raw = readFileSync(CATALOG_PATH, "utf-8");
  const d = JSON.parse(raw) as { models: unknown[] };
  expect(d.models.length).toBeGreaterThanOrEqual(50);
});

test("every catalog model has required fields", () => {
  const raw = readFileSync(CATALOG_PATH, "utf-8");
  const d = JSON.parse(raw) as {
    models: Array<{
      id: string;
      provider: string;
      display_name: string;
      context_window: number;
      free: boolean;
      tier: string;
    }>;
  };
  for (const m of d.models) {
    expect(m).toHaveProperty("id");
    expect(m).toHaveProperty("provider");
    expect(m).toHaveProperty("display_name");
    expect(typeof m.context_window).toBe("number");
    expect(typeof m.free).toBe("boolean");
    expect(m).toHaveProperty("tier");
  }
});

test("catalog has models from all 7 expected providers", () => {
  const raw = readFileSync(CATALOG_PATH, "utf-8");
  const d = JSON.parse(raw) as { models: Array<{ provider: string }> };
  const providers = new Set(d.models.map((m) => m.provider));
  for (const expected of [
    "anthropic",
    "openai",
    "google",
    "deepseek",
    "openrouter_free",
    "openrouter_paid",
    "ollama",
  ]) {
    expect(providers.has(expected)).toBe(true);
  }
});

test("pantheon_recommendations has entries for core agents", () => {
  const raw = readFileSync(CATALOG_PATH, "utf-8");
  const d = JSON.parse(raw) as {
    pantheon_recommendations: Record<string, unknown>;
  };
  const recs = d.pantheon_recommendations;
  for (const agent of [
    "Atlas",
    "Hephaestus",
    "Athena",
    "Hermes",
    "Hestia",
  ]) {
    expect(recs).toHaveProperty(agent);
  }
});
