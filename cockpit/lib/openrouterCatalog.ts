import { readFileSync, writeFileSync } from "node:fs";
import { paths } from "@/lib/paths";
// Type-only in the other direction (catalogFilters.ts imports `type CatalogModel`
// from this file) - no runtime circularity since that import is erased at
// compile time. deriveSeries is the single source of truth for "real
// provider from id prefix" used both here (ingest) and in the UI filters.
import { deriveSeries } from "@/lib/catalogFilters";

// Live OpenRouter models endpoint - public, no API key required.
export const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
// 12h soft TTL: cache older than this is served but flagged `stale`.
export const OR_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

// design_arena categories that stand in for coding / agentic capability.
const CODING_CATEGORIES = new Set([
  "codecategories",
  "fullstack",
  "agents",
  "agent",
  "coding",
  "code",
]);

export type DesignArenaEntry = {
  arena?: string;
  category?: string;
  elo?: number;
  win_rate?: number;
  rank?: number;
};

export type BenchmarkSummary = {
  best_elo: number | null;
  best_category: string | null;
  coding_elo: number | null;
  coding_category: string | null;
  best_rank: number | null;
  category_count: number;
};

// Artificial Analysis's own scoring, carried alongside design_arena in the
// same `benchmarks` object on ~100/343 live models. Shape confirmed live -
// straight passthrough, no derivation.
export type ArtificialAnalysis = {
  intelligence_index: number | null;
  coding_index: number | null;
  agentic_index: number | null;
};

export type OrRawModel = {
  id: string;
  canonical_slug?: string;
  hugging_face_id?: string | null;
  name?: string;
  description?: string;
  created?: number;
  context_length?: number;
  architecture?: {
    input_modalities?: string[];
    output_modalities?: string[];
    modality?: string;
    tokenizer?: string;
    instruct_type?: string | null;
  };
  pricing?: {
    prompt?: string;
    completion?: string;
    request?: string;
    image?: string;
    web_search?: string;
    internal_reasoning?: string;
    input_cache_read?: string;
    input_cache_write?: string;
  };
  top_provider?: {
    context_length?: number;
    max_completion_tokens?: number | null;
    is_moderated?: boolean;
  };
  supported_parameters?: string[];
  reasoning?: {
    mandatory?: boolean;
    default_enabled?: boolean;
    supported_efforts?: string[];
  } | null;
  knowledge_cutoff?: string | null;
  benchmarks?: {
    design_arena?: DesignArenaEntry[];
    artificial_analysis?: ArtificialAnalysis | null;
  } | null;
};

// The catalog model shape the cockpit renders. Base fields match
// models-catalog.json; live OpenRouter models carry extra optional fields
// (tools / reasoning / benchmark / knowledge_cutoff) absent on curated entries.
export type CatalogModel = {
  id: string;
  slug: string;
  provider: string;
  display_name: string;
  context_window: number;
  input_per_mtok: number | null;
  output_per_mtok: number | null;
  tier: string;
  strengths: string[];
  speed_tok_s: number | null;
  free: boolean;
  size_gb: number | null;
  notes: string | null;
  source: string | null;
  // OpenRouter extras (optional; absent on curated models)
  tools?: boolean;
  reasoning?: boolean;
  knowledge_cutoff?: string | null;
  benchmark?: BenchmarkSummary | null;
  benchmarks_raw?: DesignArenaEntry[];
  artificial_analysis?: ArtificialAnalysis | null;
  hugging_face_id?: string | null;
  // Full OR payload (widened ingest - nothing dropped). All optional/nullable
  // so curated non-OR models (Ollama, Claude-via-subscription) degrade to
  // "-" in the UI instead of breaking.
  description?: string | null;
  created?: number | null;
  modality?: string | null;
  input_modalities?: string[];
  output_modalities?: string[];
  tokenizer?: string | null;
  instruct_type?: string | null;
  max_completion_tokens?: number | null;
  is_moderated?: boolean | null;
  supported_parameters?: string[];
  // Per-Mtok fees (scaled from OR's per-token strings, same convention as
  // input_per_mtok/output_per_mtok above).
  internal_reasoning_per_mtok?: number | null;
  input_cache_read_per_mtok?: number | null;
  input_cache_write_per_mtok?: number | null;
  // Flat dollar fees (not per-token, so kept as raw amounts, not per-Mtok).
  request_price?: number | null;
  image_price?: number | null;
  web_search_price?: number | null;
};

export const OR_PROVIDERS = new Set(["openrouter_free", "openrouter_paid"]);

/** Compact summary of a model's design_arena benchmarks. Null when none present. */
export function summarizeBenchmarks(
  entries?: DesignArenaEntry[] | null,
): BenchmarkSummary | null {
  if (!entries || entries.length === 0) return null;
  let bestElo: number | null = null;
  let bestCategory: string | null = null;
  let codingElo: number | null = null;
  let codingCategory: string | null = null;
  let bestRank: number | null = null;
  for (const e of entries) {
    if (typeof e.elo === "number") {
      if (bestElo === null || e.elo > bestElo) {
        bestElo = e.elo;
        bestCategory = e.category ?? null;
      }
      if (
        e.category &&
        CODING_CATEGORIES.has(e.category) &&
        (codingElo === null || e.elo > codingElo)
      ) {
        codingElo = e.elo;
        codingCategory = e.category;
      }
    }
    if (typeof e.rank === "number" && (bestRank === null || e.rank < bestRank)) {
      bestRank = e.rank;
    }
  }
  return {
    best_elo: bestElo,
    best_category: bestCategory,
    coding_elo: codingElo,
    coding_category: codingCategory,
    best_rank: bestRank,
    category_count: entries.length,
  };
}

/** Per-token price string ("0.000002") -> price per million tokens. */
function priceToMtok(v?: string): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  // Round to 4dp to avoid float noise like 1.9999999.
  return Math.round(n * 1e6 * 1e4) / 1e4;
}

/** Flat dollar fee string ("0.0005") -> number, unscaled (not per-token). */
function priceFlat(v?: string): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return n;
}

function deriveTier(free: boolean, inputPerMtok: number | null): string {
  if (free) return "free";
  if (inputPerMtok === null) return "unknown";
  if (inputPerMtok >= 5) return "frontier";
  if (inputPerMtok >= 1) return "mid";
  return "budget";
}

/**
 * True when a raw OpenRouter row has the one field normalizeOrModel truly
 * requires (a non-empty string `id`). One malformed row from the live API
 * must not throw and abort the whole 340-model refresh - skip it instead.
 */
export function isValidOrModel(m: unknown): m is OrRawModel {
  return (
    !!m &&
    typeof m === "object" &&
    typeof (m as { id?: unknown }).id === "string" &&
    (m as { id: string }).id.length > 0
  );
}

/** Normalize a raw OpenRouter model into the cockpit CatalogModel schema. */
export function normalizeOrModel(m: OrRawModel): CatalogModel {
  const promptStr = m.pricing?.prompt ?? "";
  const completionStr = m.pricing?.completion ?? "";
  const free = promptStr === "0" && completionStr === "0";
  const inputPerMtok = priceToMtok(promptStr);
  const outputPerMtok = priceToMtok(completionStr);
  const params = m.supported_parameters ?? [];
  const tools = params.includes("tools");
  const reasoning =
    !!m.reasoning ||
    params.includes("reasoning") ||
    params.includes("include_reasoning");
  const benchmark = summarizeBenchmarks(m.benchmarks?.design_arena);
  const slug = m.id.includes("/")
    ? m.id.split("/").slice(1).join("/")
    : m.id;
  const strengths: string[] = [];
  if (tools) strengths.push("tools");
  if (reasoning) strengths.push("reasoning");
  if (benchmark?.coding_elo) strengths.push("coding");
  return {
    id: m.id,
    slug,
    // Real provider derived from the id prefix (e.g. "z-ai/glm-5.2" ->
    // "z-ai"), NOT a free/paid bucket - free vs paid is `free`/`tier` below,
    // kept as an independent dimension so provider + price filter combine.
    provider: deriveSeries(m.id),
    display_name: m.name ?? m.id,
    context_window: m.context_length ?? 0,
    input_per_mtok: inputPerMtok,
    output_per_mtok: outputPerMtok,
    tier: deriveTier(free, inputPerMtok),
    strengths,
    speed_tok_s: null,
    free,
    size_gb: null,
    notes: null,
    source: "openrouter:live",
    tools,
    reasoning,
    knowledge_cutoff: m.knowledge_cutoff ?? null,
    benchmark,
    benchmarks_raw: m.benchmarks?.design_arena,
    // Full OR payload - straight passthrough, nothing hand-filled.
    description: m.description ?? null,
    created: m.created ?? null,
    modality: m.architecture?.modality ?? null,
    input_modalities: m.architecture?.input_modalities,
    output_modalities: m.architecture?.output_modalities,
    tokenizer: m.architecture?.tokenizer ?? null,
    instruct_type: m.architecture?.instruct_type ?? null,
    max_completion_tokens: m.top_provider?.max_completion_tokens ?? null,
    is_moderated: m.top_provider?.is_moderated ?? null,
    supported_parameters: m.supported_parameters,
    internal_reasoning_per_mtok: priceToMtok(m.pricing?.internal_reasoning),
    input_cache_read_per_mtok: priceToMtok(m.pricing?.input_cache_read),
    input_cache_write_per_mtok: priceToMtok(m.pricing?.input_cache_write),
    request_price: priceFlat(m.pricing?.request),
    image_price: priceFlat(m.pricing?.image),
    web_search_price: priceFlat(m.pricing?.web_search),
    hugging_face_id: m.hugging_face_id ?? null,
    artificial_analysis: m.benchmarks?.artificial_analysis ?? null,
  };
}

// Bump whenever CatalogModel's shape changes in a way old cache files won't
// carry (e.g. this widened-ingest change). A mismatched/missing version is
// treated as incompatible so the route re-fetches live instead of serving
// (or crashing on) the old thin shape.
export const OR_CACHE_VERSION = 3;

export type OrCache = {
  cache_version: number;
  fetched_at: string;
  source: string;
  count: number;
  models: CatalogModel[];
};

/** True when a parsed cache blob matches the current CatalogModel shape. */
export function isCacheCompatible(parsed: unknown): parsed is OrCache {
  return (
    !!parsed &&
    typeof parsed === "object" &&
    (parsed as { cache_version?: unknown }).cache_version === OR_CACHE_VERSION &&
    Array.isArray((parsed as { models?: unknown }).models)
  );
}

/** GET the live OpenRouter catalog and normalize it. Throws on network/HTTP error. */
export async function fetchOpenRouterModels(
  timeoutMs = 15_000,
): Promise<CatalogModel[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(OPENROUTER_MODELS_URL, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`OpenRouter HTTP ${res.status}`);
    const json = (await res.json()) as { data?: unknown[] };
    const raw = json.data ?? [];
    // Skip malformed rows (missing/non-string id) instead of throwing -
    // one bad entry from the live API shouldn't sink the whole refresh.
    return raw.filter(isValidOrModel).map(normalizeOrModel);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read the on-disk cache. A cache from before OR_CACHE_VERSION was bumped
 * (old, narrower CatalogModel shape) is treated the same as "no cache" -
 * the caller re-fetches live rather than rendering/crashing on stale shape.
 */
export function readOrCache(): OrCache | null {
  try {
    const parsed = JSON.parse(readFileSync(paths.openrouterCache, "utf-8"));
    if (!isCacheCompatible(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Write the cache. Refuses to persist an empty result so a bad fetch can't wipe it. */
export function writeOrCache(models: CatalogModel[]): OrCache {
  if (!models || models.length === 0) {
    throw new Error("refusing to write empty OpenRouter cache");
  }
  const cache: OrCache = {
    cache_version: OR_CACHE_VERSION,
    fetched_at: new Date().toISOString(),
    source: "openrouter",
    count: models.length,
    models,
  };
  writeFileSync(paths.openrouterCache, JSON.stringify(cache, null, 2));
  return cache;
}

export function isStale(cache: OrCache | null, ttlMs = OR_CACHE_TTL_MS): boolean {
  if (!cache) return true;
  const age = Date.now() - new Date(cache.fetched_at).getTime();
  return !Number.isFinite(age) || age > ttlMs;
}

/** Refresh cache from the live endpoint. On any failure, preserve the existing cache. */
export async function refreshOrCache(): Promise<{
  cache: OrCache | null;
  error?: string;
}> {
  try {
    const models = await fetchOpenRouterModels();
    if (models.length === 0) {
      return { cache: readOrCache(), error: "OpenRouter returned no models" };
    }
    return { cache: writeOrCache(models) };
  } catch (err) {
    // Preserve whatever cache we already have - never blank it on a failed fetch.
    return { cache: readOrCache(), error: String(err) };
  }
}

/**
 * Merge curated catalog with live OpenRouter models. Curated OpenRouter entries
 * are dropped (superseded by live data); curated non-OR providers pass through
 * untouched.
 */
export function mergeCatalog(
  curatedModels: CatalogModel[],
  orModels: CatalogModel[],
): CatalogModel[] {
  const nonOr = curatedModels.filter((m) => !OR_PROVIDERS.has(m.provider));
  return [...nonOr, ...orModels];
}
