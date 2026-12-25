import { expect, test } from "vitest";
import {
  normalizeOrModel,
  summarizeBenchmarks,
  mergeCatalog,
  writeOrCache,
  isValidOrModel,
  isCacheCompatible,
  OR_CACHE_VERSION,
  type OrRawModel,
  type CatalogModel,
} from "./openrouterCatalog";

// A free, tool-capable coding model (pricing "0"/"0").
const FREE_MODEL: OrRawModel = {
  id: "poolside/laguna-xs-2.1:free",
  name: "Poolside: Laguna XS 2.1 (free)",
  description: "A free, fast coding-oriented model from Poolside.",
  created: 1783344048,
  context_length: 262144,
  architecture: {
    modality: "text->text",
    input_modalities: ["text"],
    output_modalities: ["text"],
    tokenizer: "Other",
    instruct_type: null,
  },
  pricing: { prompt: "0", completion: "0" },
  top_provider: {
    context_length: 262144,
    max_completion_tokens: 262144,
    is_moderated: false,
  },
  supported_parameters: ["reasoning", "temperature", "tool_choice", "tools"],
  reasoning: { mandatory: false, default_enabled: true },
  knowledge_cutoff: null,
};

// A paid model with design_arena benchmarks incl. a coding category, plus the
// full OpenRouter pricing breakdown (cache read/write + request/image fees).
const PAID_BENCH_MODEL: OrRawModel = {
  id: "anthropic/claude-sonnet-5",
  name: "Anthropic: Claude Sonnet 5",
  description: "Anthropic's Sonnet 5 model.",
  created: 1783000000,
  context_length: 1_000_000,
  architecture: {
    modality: "text->text",
    input_modalities: ["text", "image"],
    output_modalities: ["text"],
    tokenizer: "Claude",
    instruct_type: null,
  },
  pricing: {
    prompt: "0.000002",
    completion: "0.00001",
    request: "0.0005",
    image: "0.003",
    web_search: "0.01",
    internal_reasoning: "0.00001",
    input_cache_read: "0.0000002",
    input_cache_write: "0.0000025",
  },
  top_provider: {
    context_length: 1_000_000,
    max_completion_tokens: 128_000,
    is_moderated: true,
  },
  supported_parameters: ["tools", "reasoning", "response_format"],
  reasoning: { mandatory: false, supported_efforts: ["high", "low"] },
  benchmarks: {
    design_arena: [
      { arena: "models", category: "3d", elo: 1313, win_rate: 57.2, rank: 14 },
      { arena: "models", category: "codecategories", elo: 1319, win_rate: 57.5, rank: 9 },
      { arena: "models", category: "gamedev", elo: 1342, win_rate: 59.5, rank: 6 },
    ],
  },
};

test("normalizeOrModel maps a free tool-capable model", () => {
  const m = normalizeOrModel(FREE_MODEL);
  // provider is the REAL provider derived from the id prefix, not a
  // free/paid bucket - free vs paid is its own dimension (m.free / m.tier).
  expect(m.provider).toBe("poolside");
  expect(m.free).toBe(true);
  expect(m.input_per_mtok).toBe(0);
  expect(m.output_per_mtok).toBe(0);
  expect(m.tools).toBe(true);
  expect(m.reasoning).toBe(true);
  expect(m.context_window).toBe(262144);
  expect(m.tier).toBe("free");
  expect(m.slug).toBe("laguna-xs-2.1:free");
  expect(m.benchmark).toBeNull();
});

test("normalizeOrModel maps a paid model with per-Mtok pricing", () => {
  const m = normalizeOrModel(PAID_BENCH_MODEL);
  expect(m.provider).toBe("anthropic");
  expect(m.free).toBe(false);
  // 0.000002 * 1e6 = 2, 0.00001 * 1e6 = 10
  expect(m.input_per_mtok).toBe(2);
  expect(m.output_per_mtok).toBe(10);
  expect(m.tools).toBe(true);
  expect(m.tier).toBe("mid");
});

test("normalizeOrModel derives the real provider from the id prefix (not a free/paid bucket)", () => {
  const glm = normalizeOrModel({ ...FREE_MODEL, id: "z-ai/glm-5.2" });
  expect(glm.provider).toBe("z-ai");
});

test("normalizeOrModel strips a leading '~' latest-variant marker from the provider", () => {
  const m = normalizeOrModel({ ...PAID_BENCH_MODEL, id: "~anthropic/claude-fable-latest" });
  expect(m.provider).toBe("anthropic");
});

test("normalizeOrModel falls back to 'other' provider for a slash-less id (edge case; curated ids never pass through this function)", () => {
  const m = normalizeOrModel({ ...FREE_MODEL, id: "no-slash-id" });
  expect(m.provider).toBe("other");
});

test("normalizeOrModel maps hugging_face_id and artificial_analysis benchmark scores", () => {
  const m = normalizeOrModel({
    ...PAID_BENCH_MODEL,
    hugging_face_id: "anthropic/claude-sonnet-5",
    benchmarks: {
      ...PAID_BENCH_MODEL.benchmarks,
      artificial_analysis: { intelligence_index: 53.4, coding_index: 71.5, agentic_index: 46.7 },
    },
  });
  expect(m.hugging_face_id).toBe("anthropic/claude-sonnet-5");
  expect(m.artificial_analysis).toEqual({
    intelligence_index: 53.4,
    coding_index: 71.5,
    agentic_index: 46.7,
  });
});

test("normalizeOrModel degrades gracefully when hugging_face_id/artificial_analysis are absent", () => {
  const m = normalizeOrModel(FREE_MODEL);
  expect(m.hugging_face_id).toBeNull();
  expect(m.artificial_analysis).toBeNull();
});

test("normalizeOrModel maps description, modality, tokenizer and created", () => {
  const m = normalizeOrModel(PAID_BENCH_MODEL);
  expect(m.description).toBe("Anthropic's Sonnet 5 model.");
  expect(m.created).toBe(1783000000);
  expect(m.modality).toBe("text->text");
  expect(m.input_modalities).toEqual(["text", "image"]);
  expect(m.output_modalities).toEqual(["text"]);
  expect(m.tokenizer).toBe("Claude");
  expect(m.instruct_type).toBeNull();
});

test("normalizeOrModel maps top_provider fields", () => {
  const m = normalizeOrModel(PAID_BENCH_MODEL);
  expect(m.max_completion_tokens).toBe(128_000);
  expect(m.is_moderated).toBe(true);
});

test("normalizeOrModel maps the full pricing breakdown", () => {
  const m = normalizeOrModel(PAID_BENCH_MODEL);
  // per-token fees scaled to per-Mtok
  expect(m.internal_reasoning_per_mtok).toBe(10);
  expect(m.input_cache_read_per_mtok).toBe(0.2);
  expect(m.input_cache_write_per_mtok).toBe(2.5);
  // flat per-request / per-image fees kept as raw dollar amounts
  expect(m.request_price).toBe(0.0005);
  expect(m.image_price).toBe(0.003);
  expect(m.web_search_price).toBe(0.01);
});

test("normalizeOrModel keeps the full supported_parameters list", () => {
  const m = normalizeOrModel(PAID_BENCH_MODEL);
  expect(m.supported_parameters).toEqual(["tools", "reasoning", "response_format"]);
});

test("normalizeOrModel degrades gracefully when optional OR fields are absent", () => {
  const m = normalizeOrModel(FREE_MODEL);
  expect(m.description).toBe("A free, fast coding-oriented model from Poolside.");
  expect(m.max_completion_tokens).toBe(262144);
  expect(m.is_moderated).toBe(false);
  expect(m.request_price).toBeNull();
  expect(m.image_price).toBeNull();
  expect(m.internal_reasoning_per_mtok).toBeNull();
  expect(m.input_cache_read_per_mtok).toBeNull();
  expect(m.input_cache_write_per_mtok).toBeNull();
});

test("summarizeBenchmarks extracts best ELO, coding ELO and best rank", () => {
  const s = summarizeBenchmarks(PAID_BENCH_MODEL.benchmarks!.design_arena);
  expect(s).not.toBeNull();
  expect(s!.best_elo).toBe(1342); // gamedev is highest
  expect(s!.best_category).toBe("gamedev");
  expect(s!.coding_elo).toBe(1319); // codecategories
  expect(s!.coding_category).toBe("codecategories");
  expect(s!.best_rank).toBe(6); // lowest rank number wins
  expect(s!.category_count).toBe(3);
});

test("summarizeBenchmarks returns null with no entries", () => {
  expect(summarizeBenchmarks(undefined)).toBeNull();
  expect(summarizeBenchmarks([])).toBeNull();
});

test("normalized benchmark summary is attached to the model", () => {
  const m = normalizeOrModel(PAID_BENCH_MODEL);
  expect(m.benchmark?.best_elo).toBe(1342);
  expect(m.benchmark?.coding_elo).toBe(1319);
  expect(m.benchmarks_raw?.length).toBe(3);
});

test("mergeCatalog drops curated OpenRouter entries but keeps other providers", () => {
  const curated: CatalogModel[] = [
    { provider: "anthropic", id: "a", slug: "a", display_name: "A", context_window: 0, input_per_mtok: null, output_per_mtok: null, tier: "x", strengths: [], speed_tok_s: null, free: false, size_gb: null, notes: null, source: null },
    { provider: "ollama", id: "o", slug: "o", display_name: "O", context_window: 0, input_per_mtok: null, output_per_mtok: null, tier: "x", strengths: [], speed_tok_s: null, free: true, size_gb: null, notes: null, source: null },
    { provider: "openrouter_free", id: "stale", slug: "stale", display_name: "stale", context_window: 0, input_per_mtok: 0, output_per_mtok: 0, tier: "free", strengths: [], speed_tok_s: null, free: true, size_gb: null, notes: null, source: null },
  ];
  const live = [normalizeOrModel(FREE_MODEL), normalizeOrModel(PAID_BENCH_MODEL)];
  const merged = mergeCatalog(curated, live);
  const providers = merged.map((m) => m.provider);
  expect(providers).toContain("anthropic");
  expect(providers).toContain("ollama");
  // curated OR entry dropped, replaced by live OR
  expect(merged.find((m) => m.id === "stale")).toBeUndefined();
  expect(merged.length).toBe(4);
});

test("writeOrCache refuses to persist an empty result", () => {
  expect(() => writeOrCache([])).toThrow(/empty/);
});

// F2 hardening: one malformed row must not sink the whole refresh.
test("isValidOrModel rejects rows without a non-empty string id", () => {
  expect(isValidOrModel(FREE_MODEL)).toBe(true);
  expect(isValidOrModel({ ...FREE_MODEL, id: undefined })).toBe(false);
  expect(isValidOrModel({ ...FREE_MODEL, id: "" })).toBe(false);
  expect(isValidOrModel({ ...FREE_MODEL, id: 12345 })).toBe(false);
  expect(isValidOrModel(null)).toBe(false);
  expect(isValidOrModel(undefined)).toBe(false);
  expect(isValidOrModel("not an object")).toBe(false);
});

test("a malformed row is filtered out before normalization, not thrown on", () => {
  const rows: unknown[] = [FREE_MODEL, { name: "no id here" }, PAID_BENCH_MODEL];
  const valid = rows.filter(isValidOrModel);
  expect(valid.length).toBe(2);
  const normalized = valid.map(normalizeOrModel);
  expect(normalized.map((m) => m.id)).toEqual([FREE_MODEL.id, PAID_BENCH_MODEL.id]);
});

// The cache shape changed (widened OR fields) - a cache written by the old
// normalizer must not be trusted as-is; it should be treated as incompatible
// so the catalog route re-fetches instead of rendering a stale/thin shape.
test("isCacheCompatible accepts the current cache_version", () => {
  expect(
    isCacheCompatible({ cache_version: OR_CACHE_VERSION, models: [] }),
  ).toBe(true);
});

test("isCacheCompatible rejects a missing or stale cache_version", () => {
  expect(isCacheCompatible({ models: [] })).toBe(false);
  expect(isCacheCompatible({ cache_version: 1, models: [] })).toBe(false);
  expect(isCacheCompatible(null)).toBe(false);
  expect(isCacheCompatible({ cache_version: OR_CACHE_VERSION })).toBe(false);
});
