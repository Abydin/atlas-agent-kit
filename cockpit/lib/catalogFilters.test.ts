import { expect, test } from "vitest";
import {
  deriveSeries,
  filterModels,
  sortCatalogModels,
  type ModelFilters,
} from "./catalogFilters";
import type { CatalogModel } from "./openrouterCatalog";

function model(overrides: Partial<CatalogModel>): CatalogModel {
  return {
    id: "anthropic/claude-sonnet-5",
    slug: "claude-sonnet-5",
    provider: "anthropic",
    display_name: "Anthropic: Claude Sonnet 5",
    context_window: 1_000_000,
    input_per_mtok: 2,
    output_per_mtok: 10,
    tier: "mid",
    strengths: [],
    speed_tok_s: null,
    free: false,
    size_gb: null,
    notes: null,
    source: "openrouter:live",
    tools: true,
    reasoning: true,
    input_modalities: ["text", "image"],
    output_modalities: ["text"],
    supported_parameters: ["tools", "reasoning", "response_format"],
    created: 1_783_000_000,
    benchmark: { best_elo: 1344, best_category: "gamedev", coding_elo: 1319, coding_category: "codecategories", best_rank: 5, category_count: 8 },
    ...overrides,
  };
}

const SONNET = model({});
const GLM = model({
  id: "z-ai/glm-5.2",
  slug: "glm-5.2",
  provider: "z-ai",
  display_name: "Z.ai: GLM 5.2",
  context_window: 1_000_000,
  input_per_mtok: 0.93,
  output_per_mtok: 3,
  tools: true,
  reasoning: true,
  input_modalities: ["text"],
  output_modalities: ["text"],
  supported_parameters: ["tools", "reasoning"],
  created: 1_784_000_000,
  benchmark: { best_elo: 1375, best_category: "3d", coding_elo: 1360, coding_category: "codecategories", best_rank: 1, category_count: 12 },
});
const FREE_TINY = model({
  id: "poolside/laguna-xs-2.1:free",
  slug: "laguna-xs-2.1:free",
  provider: "poolside",
  display_name: "Poolside: Laguna XS 2.1 (free)",
  free: true,
  input_per_mtok: 0,
  output_per_mtok: 0,
  context_window: 32_000,
  tools: false,
  reasoning: false,
  input_modalities: ["text", "audio"],
  output_modalities: ["text", "audio"],
  supported_parameters: ["temperature"],
  created: 1_700_000_000,
  benchmark: null,
});
const CURATED_OLLAMA = model({
  id: "llama3.2:3b",
  slug: "llama3.2:3b",
  display_name: "Llama 3.2 3B",
  provider: "ollama",
  free: true,
  input_per_mtok: null,
  output_per_mtok: null,
  context_window: 128_000,
  tools: false,
  reasoning: false,
  input_modalities: undefined,
  output_modalities: undefined,
  supported_parameters: undefined,
  created: null,
  source: null,
  benchmark: null,
});

const ALL = [SONNET, GLM, FREE_TINY, CURATED_OLLAMA];

test("deriveSeries extracts the id prefix before the first slash", () => {
  expect(deriveSeries("anthropic/claude-sonnet-5")).toBe("anthropic");
  expect(deriveSeries("z-ai/glm-5.2")).toBe("z-ai");
});

test("deriveSeries strips a leading '~' variant marker", () => {
  expect(deriveSeries("~anthropic/claude-fable-latest")).toBe("anthropic");
});

test("deriveSeries falls back to 'other' for ids without a slash", () => {
  expect(deriveSeries("llama3.2:3b")).toBe("other");
  expect(deriveSeries("")).toBe("other");
});

test("filterModels with no filters returns everything", () => {
  expect(filterModels(ALL, {})).toHaveLength(4);
});

test("filterModels: search matches name, id or provider, case-insensitive", () => {
  const bySlug = filterModels(ALL, { search: "glm" });
  expect(bySlug.map((m) => m.id)).toEqual([GLM.id]);
  const byName = filterModels(ALL, { search: "SONNET" });
  expect(byName.map((m) => m.id)).toEqual([SONNET.id]);
  const byProvider = filterModels(ALL, { search: "z-ai" });
  expect(byProvider.map((m) => m.id)).toEqual([GLM.id]);
});

test("filterModels: freeOnly keeps only free models", () => {
  const out = filterModels(ALL, { freeOnly: true });
  expect(out.map((m) => m.id).sort()).toEqual([CURATED_OLLAMA.id, FREE_TINY.id].sort());
});

test("filterModels: inputModalities is an OR within the set", () => {
  const out = filterModels(ALL, { inputModalities: ["image"] });
  expect(out.map((m) => m.id)).toEqual([SONNET.id]);
  const audio = filterModels(ALL, { inputModalities: ["audio"] });
  expect(audio.map((m) => m.id)).toEqual([FREE_TINY.id]);
});

test("filterModels: outputModalities is an OR within the set", () => {
  const out = filterModels(ALL, { outputModalities: ["audio"] });
  expect(out.map((m) => m.id)).toEqual([FREE_TINY.id]);
});

test("filterModels: capabilities is an AND within the set", () => {
  // tools+reasoning: both Sonnet and GLM qualify
  const both = filterModels(ALL, { capabilities: ["tools", "reasoning"] });
  expect(both.map((m) => m.id).sort()).toEqual([GLM.id, SONNET.id].sort());
  // structured_output (response_format) only on Sonnet
  const structured = filterModels(ALL, { capabilities: ["structured_output"] });
  expect(structured.map((m) => m.id)).toEqual([SONNET.id]);
});

test("filterModels: providers filters on the model's real provider, OR within the set", () => {
  const out = filterModels(ALL, { providers: ["anthropic", "z-ai"] });
  expect(out.map((m) => m.id).sort()).toEqual([GLM.id, SONNET.id].sort());
});

test("filterModels: priceBucket free/under1/under5", () => {
  expect(filterModels(ALL, { priceBucket: "free" }).map((m) => m.id)).toEqual([FREE_TINY.id]);
  expect(filterModels(ALL, { priceBucket: "under1" }).map((m) => m.id).sort()).toEqual(
    [FREE_TINY.id, GLM.id].sort(),
  );
  // under5 includes free + under1, excludes null-priced curated model
  expect(filterModels(ALL, { priceBucket: "under5" }).map((m) => m.id).sort()).toEqual(
    [FREE_TINY.id, GLM.id, SONNET.id].sort(),
  );
});

test("filterModels: contextBucket enforces a minimum context window", () => {
  const big = filterModels(ALL, { contextBucket: "1m" });
  expect(big.map((m) => m.id).sort()).toEqual([GLM.id, SONNET.id].sort());
  const mid = filterModels(ALL, { contextBucket: "128k" });
  expect(mid.map((m) => m.id).sort()).toEqual([CURATED_OLLAMA.id, GLM.id, SONNET.id].sort());
});

test("filterModels: benchmarkedOnly keeps only models with a benchmark summary", () => {
  const out = filterModels(ALL, { benchmarkedOnly: true });
  expect(out.map((m) => m.id).sort()).toEqual([GLM.id, SONNET.id].sort());
});

test("filterModels: dimensions combine with AND", () => {
  const filters: ModelFilters = { providers: ["z-ai"], capabilities: ["reasoning"], priceBucket: "under1" };
  expect(filterModels(ALL, filters).map((m) => m.id)).toEqual([GLM.id]);
});

test("sortCatalogModels: newest sorts by created descending", () => {
  const out = sortCatalogModels(ALL, "newest");
  expect(out.map((m) => m.id)).toEqual([GLM.id, SONNET.id, FREE_TINY.id, CURATED_OLLAMA.id]);
});

test("sortCatalogModels: name sorts alphabetically", () => {
  const out = sortCatalogModels(ALL, "name");
  expect(out.map((m) => m.display_name)).toEqual([
    "Anthropic: Claude Sonnet 5",
    "Llama 3.2 3B",
    "Poolside: Laguna XS 2.1 (free)",
    "Z.ai: GLM 5.2",
  ]);
});

test("sortCatalogModels: output_price sorts cheapest output first, nulls last", () => {
  const out = sortCatalogModels(ALL, "output_price");
  expect(out.map((m) => m.id)).toEqual([FREE_TINY.id, GLM.id, SONNET.id, CURATED_OLLAMA.id]);
});

test("sortCatalogModels: benchmark sorts by best ELO desc, then best rank asc as tiebreak", () => {
  const out = sortCatalogModels(ALL, "benchmark");
  // GLM 1375 > SONNET 1344; unbenchmarked models (-1) sink to the bottom
  expect(out.map((m) => m.id)).toEqual([GLM.id, SONNET.id, FREE_TINY.id, CURATED_OLLAMA.id]);
});
