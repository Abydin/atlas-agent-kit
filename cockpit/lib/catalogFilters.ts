// Pure, client-safe filter/sort logic for the Models catalog. Deliberately
// has NO imports of node:fs/paths (openrouterCatalog.ts has those) so this
// module can be imported directly from client components (ModelsView.tsx)
// without pulling server-only code into the browser bundle, AND from
// openrouterCatalog.ts itself (server-side, at ingest time) to derive the
// real provider. Only a type-only import of CatalogModel is used below
// (erased at compile time - no runtime circular dependency).
import type { CatalogModel } from "./openrouterCatalog";

/**
 * Real provider/series derived structurally from the id prefix before the
 * first "/" (e.g. "anthropic/claude-sonnet-5" -> "anthropic", "z-ai/glm-5.2"
 * -> "z-ai"). Not a hand-maintained list - whatever prefixes OpenRouter's
 * own ids use show up here (confirmed live: ~52 distinct providers). OR
 * uses a leading "~" on some ids as a "latest" variant marker
 * ("~anthropic/claude-fable-latest") - stripped so it folds into the same
 * provider bucket. IDs with NO slash (curated/local entries - Claude
 * subscription, Ollama - which never pass through this function) fall back
 * to "other" if ever called on one.
 */
export function deriveSeries(id: string): string {
  if (!id) return "other";
  const idx = id.indexOf("/");
  if (idx === -1) return "other";
  const prefix = id.slice(0, idx).toLowerCase();
  return (prefix.startsWith("~") ? prefix.slice(1) : prefix) || "other";
}

export type PriceBucket = "any" | "free" | "under1" | "under5";
export type ContextBucket = "any" | "32k" | "128k" | "1m";

const CONTEXT_THRESHOLDS: Record<Exclude<ContextBucket, "any">, number> = {
  "32k": 32_000,
  "128k": 128_000,
  "1m": 1_000_000,
};

export type ModelFilters = {
  /** Matches display_name, id, provider and (if present) description. */
  search?: string;
  /** architecture.input_modalities values (text/image/file/video/audio); OR within the set. */
  inputModalities?: string[];
  /** architecture.output_modalities values (text/image/audio); OR within the set. */
  outputModalities?: string[];
  /** "tools" | "reasoning" | "structured_output" (or any raw supported_parameters value); AND within the set. */
  capabilities?: string[];
  /** Real provider (model.provider, post-deriveSeries for OR models); OR within the set. */
  providers?: string[];
  priceBucket?: PriceBucket;
  contextBucket?: ContextBucket;
  freeOnly?: boolean;
  /** Only models that carry a design_arena benchmark summary. */
  benchmarkedOnly?: boolean;
};

function hasCapability(m: CatalogModel, cap: string): boolean {
  if (cap === "tools") return !!m.tools;
  if (cap === "reasoning") return !!m.reasoning;
  if (cap === "structured_output") {
    return !!m.supported_parameters?.some(
      (p) => p === "structured_outputs" || p === "response_format",
    );
  }
  return !!m.supported_parameters?.includes(cap);
}

/**
 * Apply the full filter set. AND across dimensions (search, modality,
 * capabilities, provider, price, context, freeOnly, benchmarkedOnly); OR
 * within a multi-select dimension (e.g. inputModalities: ["text","image"]
 * matches either). Pure - no I/O.
 */
export function filterModels(
  models: CatalogModel[],
  filters: ModelFilters,
): CatalogModel[] {
  const search = (filters.search ?? "").trim().toLowerCase();
  const inputModalities = filters.inputModalities ?? [];
  const outputModalities = filters.outputModalities ?? [];
  const capabilities = filters.capabilities ?? [];
  const providers = filters.providers ?? [];
  const priceBucket = filters.priceBucket ?? "any";
  const contextBucket = filters.contextBucket ?? "any";

  return models.filter((m) => {
    if (filters.freeOnly && !m.free) return false;
    if (filters.benchmarkedOnly && !m.benchmark) return false;

    if (search) {
      const hay = `${m.display_name} ${m.id} ${m.provider} ${m.description ?? ""}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }

    if (inputModalities.length > 0) {
      const mods = m.input_modalities ?? [];
      if (!inputModalities.some((mod) => mods.includes(mod))) return false;
    }

    if (outputModalities.length > 0) {
      const mods = m.output_modalities ?? [];
      if (!outputModalities.some((mod) => mods.includes(mod))) return false;
    }

    if (capabilities.length > 0) {
      if (!capabilities.every((cap) => hasCapability(m, cap))) return false;
    }

    if (providers.length > 0) {
      if (!providers.includes(m.provider)) return false;
    }

    if (priceBucket !== "any") {
      const price = m.input_per_mtok;
      if (priceBucket === "free" && price !== 0) return false;
      if (priceBucket === "under1" && !(price !== null && price < 1)) return false;
      if (priceBucket === "under5" && !(price !== null && price < 5)) return false;
    }

    if (contextBucket !== "any") {
      const threshold = CONTEXT_THRESHOLDS[contextBucket];
      if ((m.context_window ?? 0) < threshold) return false;
    }

    return true;
  });
}

export type CatalogSortKey =
  | "benchmark"
  | "price"
  | "output_price"
  | "context"
  | "newest"
  | "name";

/** Sort comparators. Missing values always sink to the bottom. Pure - no I/O. */
export function sortCatalogModels(
  models: CatalogModel[],
  key: CatalogSortKey,
): CatalogModel[] {
  const out = [...models];
  if (key === "benchmark") {
    // Best ELO desc; when tied (including both unbenchmarked at -1), lower
    // best_rank (closer to #1) wins the tiebreak.
    out.sort((a, b) => {
      const eloDiff = (b.benchmark?.best_elo ?? -1) - (a.benchmark?.best_elo ?? -1);
      if (eloDiff !== 0) return eloDiff;
      return (a.benchmark?.best_rank ?? Infinity) - (b.benchmark?.best_rank ?? Infinity);
    });
  } else if (key === "price") {
    out.sort((a, b) => (a.input_per_mtok ?? Infinity) - (b.input_per_mtok ?? Infinity));
  } else if (key === "output_price") {
    out.sort((a, b) => (a.output_per_mtok ?? Infinity) - (b.output_per_mtok ?? Infinity));
  } else if (key === "context") {
    out.sort((a, b) => (b.context_window ?? 0) - (a.context_window ?? 0));
  } else if (key === "newest") {
    out.sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
  } else if (key === "name") {
    out.sort((a, b) => a.display_name.localeCompare(b.display_name));
  }
  return out;
}
