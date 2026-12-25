"use client";

import { useEffect, useMemo, useState } from "react";
import {
  deriveSeries,
  filterModels,
  sortCatalogModels,
  type CatalogSortKey,
  type ModelFilters,
  type PriceBucket,
  type ContextBucket,
} from "@/lib/catalogFilters";

// ---------------------------------------------------------------------------
// Types (match models-catalog.json + live OpenRouter extras)
// ---------------------------------------------------------------------------

type BenchmarkSummary = {
  best_elo: number | null;
  best_category: string | null;
  coding_elo: number | null;
  coding_category: string | null;
  best_rank: number | null;
  category_count: number;
};

type DesignArenaEntry = {
  arena?: string;
  category?: string;
  elo?: number;
  win_rate?: number;
  rank?: number;
};

type ArtificialAnalysis = {
  intelligence_index: number | null;
  coding_index: number | null;
  agentic_index: number | null;
};

type CatalogModel = {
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
  // Full OR payload (widened ingest, all optional - curated models render "-")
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
  internal_reasoning_per_mtok?: number | null;
  input_cache_read_per_mtok?: number | null;
  input_cache_write_per_mtok?: number | null;
  request_price?: number | null;
  image_price?: number | null;
  web_search_price?: number | null;
};

type AgentRec = {
  role: string;
  primary: string;
  primary_rationale?: string;
  capped_fallback?: string;
  local_fallback?: string;
  paid_upgrade?: string;
  notes?: string;
};

// Live per-agent routing state (g-025), from /api/models/routing ->
// lib/modelRouting.describeAgentRoute, resolved against config/model-routing.json
// - the actual source consumed at agent-spawn time. Replaces the AgentRec-derived
// "Fallback chain" column below, which read a separately-maintained catalog
// file that had drifted from real routing.
type RouteEntry = { provider: string; model?: string };
type AgentRouteInfo = {
  agent: string;
  capped: boolean;
  normal: RouteEntry;
  cappedFallback: RouteEntry;
  effective: RouteEntry;
};

type OrMeta = {
  fetched_at: string | null;
  count: number;
  stale: boolean;
  error: string | null;
};

type CatalogData = {
  meta: {
    generated: string;
    note: string;
    or_free_rate_limits: string;
    or_paid_pricing: string;
    sources: string[];
  };
  models: CatalogModel[];
  pantheon_recommendations: Record<string, string | string[] | AgentRec>;
  or_meta?: OrMeta;
};

type RuntimeConfig = {
  free_model_primary: string | boolean;
  openrouter_model?: string;
  claude_capped?: boolean;
  claude_capped_until?: string;
};

// ---------------------------------------------------------------------------
// Provider display config
// ---------------------------------------------------------------------------

type ProviderDef = {
  id: string;
  label: string;
  sub: string;
  border: string;
  glow: string;
  badge: string;
  freeBadge: string;
  paidBadge: string;
  dot: string;
  labelColor: string;
};

const PROVIDER_DEFS: Record<string, ProviderDef> = {
  anthropic: {
    id: "anthropic",
    label: "Anthropic",
    sub: "Claude family",
    border: "border-cyan-500/30",
    glow: "shadow-cyan-500/10",
    badge: "bg-cyan-500/10 text-cyan-400",
    freeBadge: "bg-cyan-500/10 text-cyan-400",
    paidBadge: "bg-cyan-900/40 text-cyan-300",
    dot: "bg-cyan-400",
    labelColor: "text-cyan-400",
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    sub: "GPT family",
    border: "border-emerald-500/30",
    glow: "shadow-emerald-500/10",
    badge: "bg-emerald-500/10 text-emerald-400",
    freeBadge: "bg-emerald-500/10 text-emerald-400",
    paidBadge: "bg-emerald-900/40 text-emerald-300",
    dot: "bg-emerald-400",
    labelColor: "text-emerald-400",
  },
  google: {
    id: "google",
    label: "Google",
    sub: "Gemini family",
    border: "border-blue-500/30",
    glow: "shadow-blue-500/10",
    badge: "bg-blue-500/10 text-blue-400",
    freeBadge: "bg-blue-500/10 text-blue-400",
    paidBadge: "bg-blue-900/40 text-blue-300",
    dot: "bg-blue-400",
    labelColor: "text-blue-400",
  },
  deepseek: {
    id: "deepseek",
    label: "DeepSeek",
    sub: "V4 family",
    border: "border-rose-500/30",
    glow: "shadow-rose-500/10",
    badge: "bg-rose-500/10 text-rose-400",
    freeBadge: "bg-rose-500/10 text-rose-400",
    paidBadge: "bg-rose-900/40 text-rose-300",
    dot: "bg-rose-400",
    labelColor: "text-rose-400",
  },
  ollama: {
    id: "ollama",
    label: "Ollama",
    sub: "local / on-device",
    border: "border-green-500/30",
    glow: "shadow-green-500/10",
    badge: "bg-green-500/10 text-green-400",
    freeBadge: "bg-green-500/10 text-green-400",
    paidBadge: "bg-green-900/40 text-green-300",
    dot: "bg-green-400",
    labelColor: "text-green-400",
  },
};

// Generic fallback for the ~48 real providers (z-ai, qwen, mistralai, nvidia,
// minimax, moonshotai, ...) that don't have a hand-picked color above -
// purely a styling choice, not model data. Every provider still renders
// correctly, just without a bespoke color.
const DEFAULT_PROVIDER_DEF: ProviderDef = {
  id: "other",
  label: "",
  sub: "",
  border: "border-fuchsia-500/20",
  glow: "shadow-fuchsia-500/10",
  badge: "bg-fuchsia-500/10 text-fuchsia-300",
  freeBadge: "bg-green-500/10 text-green-400",
  paidBadge: "bg-fuchsia-900/40 text-fuchsia-300",
  dot: "bg-fuchsia-400",
  labelColor: "text-fuchsia-300",
};

function providerLabel(provider: string): string {
  return PROVIDER_DEFS[provider]?.label ?? provider.replace(/-/g, " ");
}

function providerDef(provider: string): ProviderDef {
  return PROVIDER_DEFS[provider] ?? DEFAULT_PROVIDER_DEF;
}

// Providers surfaced first, in this order, when present - the ones curated
// entries exist for (subscription Claude, direct GPT, etc). Everything else
// (all ~48 remaining real OR providers) follows sorted by model count desc,
// with local/on-device Ollama pinned last.
const KNOWN_PROVIDER_ORDER = ["anthropic", "openai", "google", "deepseek"];

// Chips rendered per section before "show all" kicks in (keeps 340+ models responsive).
const CHIP_CAP = 48;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fmtPrice(val: number | null): string {
  if (val === null || val === 0) return "free";
  return `$${val}/Mtok`;
}

function fmtCtx(ctx: number): string {
  if (ctx >= 1_000_000) return `${(ctx / 1_000_000).toFixed(0)}M`;
  if (ctx >= 1_000) return `${Math.round(ctx / 1_000)}K`;
  return String(ctx);
}

function fmtSpeed(tok: number | null): string {
  if (!tok) return "-";
  return `${tok} tok/s`;
}

function fmtFlat(val: number | null | undefined): string {
  if (val === null || val === undefined) return "-";
  if (val === 0) return "free";
  return `$${val}`;
}

function fmtCreated(unixSeconds: number | null | undefined): string {
  if (!unixSeconds) return "-";
  const d = new Date(unixSeconds * 1000);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toISOString().slice(0, 10);
}

function fmtModality(m: CatalogModel): string {
  if (m.modality) return m.modality.replace("->", " → ");
  const inp = m.input_modalities?.join("+");
  const out = m.output_modalities?.join("+");
  if (inp && out) return `${inp} → ${out}`;
  return "-";
}

function fmtWhen(iso: string | null): string {
  if (!iso) return "never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "unknown";
  const mins = Math.round((Date.now() - d.getTime()) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

// Compact per-modality icon glyphs - purely a rendering choice over the real
// architecture.input_modalities/output_modalities values, not invented data.
const MODALITY_ICON: Record<string, string> = {
  text: "T",
  image: "🖼",
  file: "📄",
  video: "🎞",
  audio: "🔊",
};

function modalityIcons(mods: string[] | undefined): string[] {
  if (!mods || mods.length === 0) return [];
  // "text" is implicit/universal - skip it in the compact badge row.
  return mods.filter((m) => m !== "text").map((m) => MODALITY_ICON[m] ?? m[0]?.toUpperCase() ?? "?");
}

// ---------------------------------------------------------------------------
// Model detail drawer
// ---------------------------------------------------------------------------

function ModelDetail({
  model,
  onClose,
  onToggleCompare,
  inCompare,
}: {
  model: CatalogModel;
  onClose: () => void;
  onToggleCompare?: (m: CatalogModel) => void;
  inCompare?: boolean;
}) {
  const def = providerDef(model.provider);
  const labelColor = def.labelColor;
  const bench = model.benchmark;
  const aa = model.artificial_analysis;
  // "Is this a live OpenRouter model" is a source check, not a provider-name
  // check - provider now holds the real brand (anthropic/openai/z-ai/...)
  // which curated (non-OR) entries can share, so it can't disambiguate.
  const isOr = model.source === "openrouter:live";
  const topCategories = (model.benchmarks_raw ?? [])
    .filter((e) => typeof e.elo === "number")
    .sort((a, b) => (b.elo ?? 0) - (a.elo ?? 0))
    .slice(0, 6);

  return (
    <div
      className="glass rounded-2xl border border-[var(--line)] p-5 shadow-xl"
      style={{ background: "var(--panel)" }}
    >
      {/* header */}
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className={`font-display text-sm font-semibold tracking-wide ${labelColor}`}>
            {model.display_name}
          </div>
          <div className="readout mt-0.5 text-[var(--muted)]">
            {providerLabel(model.provider)} · <span className="font-mono">{model.id}</span>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {model.tools && (
            <span className="rounded-md bg-amber-500/10 px-2 py-0.5 text-[0.6rem] font-mono text-amber-400">
              TOOLS
            </span>
          )}
          <span
            className={`rounded-md px-2 py-0.5 text-[0.6rem] font-mono ${
              model.free
                ? "bg-green-500/10 text-green-400"
                : "bg-zinc-500/10 text-zinc-400"
            }`}
          >
            {model.free ? "FREE" : "PAID"}
          </span>
          <span className="rounded-md bg-white/5 px-2 py-0.5 text-[0.6rem] font-mono text-[var(--muted)] ring-1 ring-[var(--line)]">
            {model.tier}
          </span>
          {onToggleCompare && (
            <button
              onClick={() => onToggleCompare(model)}
              className={`rounded-md px-2 py-0.5 text-[0.6rem] font-mono ring-1 transition-colors ${
                inCompare
                  ? "bg-[var(--accent)]/15 text-[var(--accent)] ring-[var(--accent)]/40"
                  : "bg-white/5 text-[var(--muted)] ring-[var(--line)] hover:text-[var(--text)]"
              }`}
            >
              {inCompare ? "✓ comparing" : "+ compare"}
            </button>
          )}
          <button
            onClick={onClose}
            className="ml-1 rounded-lg p-1 text-[var(--muted)] hover:bg-white/10 hover:text-[var(--text)] transition-colors"
            aria-label="Close"
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
              <path d="M1 1l12 12M13 1L1 13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>

      {/* description */}
      {model.description && (
        <p className="readout mb-4 leading-relaxed text-[var(--muted)]">{model.description}</p>
      )}

      {/* stats grid */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 mb-2">
        <Stat label="Context" value={fmtCtx(model.context_window)} />
        <Stat label="Max output" value={model.max_completion_tokens ? fmtCtx(model.max_completion_tokens) : "-"} />
        <Stat label="Modality" value={fmtModality(model)} />
        <Stat label="Speed" value={fmtSpeed(model.speed_tok_s)} />
      </div>

      {/* pricing grid (full OR breakdown) */}
      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Input / Mtok" value={fmtPrice(model.input_per_mtok)} />
        <Stat label="Output / Mtok" value={fmtPrice(model.output_per_mtok)} />
        <Stat label="Cache read / Mtok" value={fmtPrice(model.input_cache_read_per_mtok ?? null)} />
        <Stat label="Cache write / Mtok" value={fmtPrice(model.input_cache_write_per_mtok ?? null)} />
        <Stat label="Reasoning / Mtok" value={fmtPrice(model.internal_reasoning_per_mtok ?? null)} />
        <Stat label="Per request" value={fmtFlat(model.request_price)} />
        <Stat label="Per image" value={fmtFlat(model.image_price)} />
        <Stat label="Web search" value={fmtFlat(model.web_search_price)} />
      </div>

      {/* benchmarks: design_arena summary + per-category breakdown */}
      {bench && (
        <div className="mb-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat
            label={`Best ELO${bench.best_category ? ` · ${bench.best_category}` : ""}`}
            value={bench.best_elo !== null ? String(bench.best_elo) : "-"}
          />
          <Stat
            label="Coding ELO"
            value={bench.coding_elo !== null ? String(bench.coding_elo) : "-"}
          />
          <Stat label="Best rank" value={bench.best_rank !== null ? `#${bench.best_rank}` : "-"} />
          <Stat label="Arenas" value={String(bench.category_count)} />
        </div>
      )}
      {topCategories.length > 0 && (
        <div className="mb-4 max-h-32 overflow-y-auto rounded-lg border border-[var(--line)] bg-white/[0.02] p-2">
          <div className="readout mb-1 text-[var(--muted)]">design_arena · top categories</div>
          <div className="flex flex-wrap gap-1.5">
            {topCategories.map((c) => (
              <span
                key={`${c.arena}-${c.category}`}
                className="rounded-md bg-white/[0.03] px-2 py-0.5 font-mono text-[0.6rem] text-[var(--text)] ring-1 ring-[var(--line)]"
              >
                {c.category}: ELO {c.elo}
                {c.rank !== undefined ? ` · #${c.rank}` : ""}
                {c.win_rate !== undefined ? ` · ${c.win_rate}%` : ""}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* artificial_analysis benchmark scores (second benchmark source in the payload) */}
      {aa && (aa.intelligence_index !== null || aa.coding_index !== null || aa.agentic_index !== null) && (
        <div className="mb-4 grid grid-cols-3 gap-2">
          <Stat label="AA intelligence" value={aa.intelligence_index !== null ? String(aa.intelligence_index) : "-"} />
          <Stat label="AA coding" value={aa.coding_index !== null ? String(aa.coding_index) : "-"} />
          <Stat label="AA agentic" value={aa.agentic_index !== null ? String(aa.agentic_index) : "-"} />
        </div>
      )}

      {/* metadata row */}
      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Tokenizer" value={model.tokenizer ?? "-"} />
        <Stat label="Instruct type" value={model.instruct_type ?? "-"} />
        <Stat label="Created" value={fmtCreated(model.created)} />
        <Stat label="Moderated" value={model.is_moderated === null || model.is_moderated === undefined ? "-" : model.is_moderated ? "yes" : "no"} />
      </div>

      {/* capability flags */}
      <div className="mb-3 flex flex-wrap gap-1.5">
        {model.tools && (
          <span className="rounded-md bg-amber-500/10 px-2 py-0.5 text-[0.6rem] text-amber-400 ring-1 ring-amber-500/20">
            tool-calling
          </span>
        )}
        {model.reasoning && (
          <span className="rounded-md bg-violet-500/10 px-2 py-0.5 text-[0.6rem] text-violet-400 ring-1 ring-violet-500/20">
            reasoning
          </span>
        )}
        {model.knowledge_cutoff && (
          <span className="rounded-md bg-white/5 px-2 py-0.5 text-[0.6rem] text-[var(--muted)] ring-1 ring-[var(--line)]">
            cutoff {model.knowledge_cutoff}
          </span>
        )}
        {model.strengths.map((s) => (
          <span
            key={s}
            className="rounded-md bg-white/5 px-2 py-0.5 text-[0.6rem] text-[var(--muted)] ring-1 ring-[var(--line)]"
          >
            {s}
          </span>
        ))}
      </div>

      {/* supported_parameters chips (full OR list) */}
      {model.supported_parameters && model.supported_parameters.length > 0 && (
        <div className="mb-3">
          <div className="readout mb-1.5 text-[var(--muted)]">supported parameters</div>
          <div className="flex flex-wrap gap-1.5">
            {model.supported_parameters.map((p) => (
              <span
                key={p}
                className="rounded-md bg-white/[0.03] px-2 py-0.5 font-mono text-[0.6rem] text-[var(--muted)] ring-1 ring-[var(--line)]"
              >
                {p}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* notes */}
      {model.notes && (
        <p className="readout text-[var(--muted)] leading-relaxed">{model.notes}</p>
      )}

      {/* source + external links */}
      <div className="mt-3 flex items-center justify-between border-t border-[var(--line)] pt-2">
        {model.source && (
          <span className="readout text-[var(--muted)]">source: {model.source}</span>
        )}
        <div className="flex items-center gap-3">
          {model.hugging_face_id && (
            <a
              href={`https://huggingface.co/${model.hugging_face_id}`}
              target="_blank"
              rel="noreferrer"
              className="readout text-[var(--accent)] hover:underline"
            >
              HuggingFace ↗
            </a>
          )}
          {isOr && (
            <a
              href={`https://openrouter.ai/${model.id}`}
              target="_blank"
              rel="noreferrer"
              className="readout text-[var(--accent)] hover:underline"
            >
              View on OpenRouter ↗
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Compare table - attribute-per-row, model-per-column (mirrors
// openrouter.ai/compare). Missing values render "-".
// ---------------------------------------------------------------------------

const MAX_COMPARE = 3;

type CompareRow = {
  label: string;
  get: (m: CatalogModel) => string;
};

const COMPARE_ROWS: CompareRow[] = [
  { label: "Provider", get: (m) => providerLabel(m.provider) },
  { label: "Free / paid", get: (m) => (m.free ? "free" : "paid") },
  { label: "Tier", get: (m) => m.tier },
  { label: "Context window", get: (m) => fmtCtx(m.context_window) },
  { label: "Max output tokens", get: (m) => (m.max_completion_tokens ? fmtCtx(m.max_completion_tokens) : "-") },
  { label: "Modality", get: (m) => fmtModality(m) },
  { label: "Input / Mtok", get: (m) => fmtPrice(m.input_per_mtok) },
  { label: "Output / Mtok", get: (m) => fmtPrice(m.output_per_mtok) },
  { label: "Cache read / Mtok", get: (m) => fmtPrice(m.input_cache_read_per_mtok ?? null) },
  { label: "Cache write / Mtok", get: (m) => fmtPrice(m.input_cache_write_per_mtok ?? null) },
  { label: "Reasoning / Mtok", get: (m) => fmtPrice(m.internal_reasoning_per_mtok ?? null) },
  { label: "Per request", get: (m) => fmtFlat(m.request_price) },
  { label: "Per image", get: (m) => fmtFlat(m.image_price) },
  { label: "Tokenizer", get: (m) => m.tokenizer ?? "-" },
  { label: "Tool-calling", get: (m) => (m.tools ? "yes" : "-") },
  { label: "Reasoning", get: (m) => (m.reasoning ? "yes" : "-") },
  {
    label: "Supported params",
    get: (m) => (m.supported_parameters?.length ? String(m.supported_parameters.length) : "-"),
  },
  {
    label: "Best ELO",
    get: (m) => (m.benchmark?.best_elo !== null && m.benchmark?.best_elo !== undefined ? String(m.benchmark.best_elo) : "-"),
  },
  {
    label: "Best rank",
    get: (m) => (m.benchmark?.best_rank !== null && m.benchmark?.best_rank !== undefined ? `#${m.benchmark.best_rank}` : "-"),
  },
  {
    label: "Coding ELO",
    get: (m) => (m.benchmark?.coding_elo !== null && m.benchmark?.coding_elo !== undefined ? String(m.benchmark.coding_elo) : "-"),
  },
  {
    label: "AA intelligence",
    get: (m) => (m.artificial_analysis?.intelligence_index ?? null) !== null ? String(m.artificial_analysis!.intelligence_index) : "-",
  },
  {
    label: "AA coding",
    get: (m) => (m.artificial_analysis?.coding_index ?? null) !== null ? String(m.artificial_analysis!.coding_index) : "-",
  },
  { label: "Created", get: (m) => fmtCreated(m.created) },
  {
    label: "Moderated",
    get: (m) => (m.is_moderated === null || m.is_moderated === undefined ? "-" : m.is_moderated ? "yes" : "no"),
  },
];

function CompareTable({
  models,
  onRemove,
  onClose,
}: {
  models: CatalogModel[];
  onRemove: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <div className="glass rounded-2xl border border-[var(--line)] shadow-xl" style={{ background: "var(--panel)" }}>
      <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-3">
        <span className="font-display text-sm tracking-wide text-[var(--text)]">Compare models</span>
        <button
          onClick={onClose}
          className="rounded-lg p-1 text-[var(--muted)] hover:bg-white/10 hover:text-[var(--text)] transition-colors"
          aria-label="Close comparison"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <path d="M1 1l12 12M13 1L1 13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--line)]">
              <th className="readout sticky left-0 min-w-[9rem] bg-[var(--panel)] px-5 py-2 text-left font-normal text-[var(--muted)]">
                Attribute
              </th>
              {models.map((m) => {
                const def = providerDef(m.provider);
                return (
                  <th key={m.id} className="min-w-[12rem] px-5 py-2 text-left">
                    <div className="flex items-center justify-between gap-2">
                      <span className={`font-display text-xs font-semibold tracking-wide ${def.labelColor}`}>
                        {m.display_name}
                      </span>
                      <button
                        onClick={() => onRemove(m.id)}
                        className="readout text-[var(--muted)] hover:text-[var(--text)]"
                        aria-label={`Remove ${m.display_name}`}
                      >
                        ✕
                      </button>
                    </div>
                    <div className="readout mt-0.5 font-mono text-[var(--muted)]">{m.id}</div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {COMPARE_ROWS.map((row, i) => (
              <tr
                key={row.label}
                className={`border-b border-[var(--line)]/40 last:border-0 ${i % 2 === 0 ? "" : "bg-white/[0.01]"}`}
              >
                <td className="readout sticky left-0 bg-[var(--panel)] px-5 py-2 text-[var(--muted)]">
                  {row.label}
                </td>
                {models.map((m) => (
                  <td key={m.id} className="px-5 py-2 font-mono text-xs text-[var(--text)]">
                    {row.get(m)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CompareTray({
  models,
  onRemove,
  onClear,
  onOpen,
}: {
  models: CatalogModel[];
  onRemove: (id: string) => void;
  onClear: () => void;
  onOpen: () => void;
}) {
  if (models.length === 0) return null;
  return (
    <div className="glass sticky bottom-2 z-10 flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--accent)]/30 bg-[var(--panel)] p-3 shadow-xl">
      <span className="readout text-[var(--muted)]">compare ({models.length}/{MAX_COMPARE})</span>
      {models.map((m) => (
        <span
          key={m.id}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--line)] bg-white/[0.03] px-2 py-1 text-[0.65rem] font-mono text-[var(--text)]"
        >
          <span className="max-w-[10rem] truncate">{m.display_name}</span>
          <button onClick={() => onRemove(m.id)} className="text-[var(--muted)] hover:text-[var(--text)]" aria-label={`Remove ${m.display_name}`}>
            ✕
          </button>
        </span>
      ))}
      <div className="ml-auto flex items-center gap-2">
        <button
          onClick={onClear}
          className="readout text-[var(--muted)] hover:underline"
        >
          clear
        </button>
        <button
          onClick={onOpen}
          disabled={models.length < 2}
          className="rounded-lg border border-[var(--accent)]/50 bg-[var(--accent)]/10 px-3 py-1 text-[0.65rem] font-mono text-[var(--accent)] transition-colors hover:bg-[var(--accent)]/20 disabled:opacity-40"
        >
          Compare →
        </button>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-[var(--line)] bg-white/[0.02] px-3 py-2">
      <div className="readout text-[var(--muted)] truncate">{label}</div>
      <div className="mt-0.5 font-mono text-xs text-[var(--text)]">{value}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Provider section
// ---------------------------------------------------------------------------

function ProviderSection({
  providerKey,
  models,
  onSelect,
  selectedId,
  compareIds,
  onToggleCompare,
}: {
  providerKey: string;
  models: CatalogModel[];
  onSelect: (m: CatalogModel) => void;
  selectedId: string | null;
  compareIds: string[];
  onToggleCompare: (m: CatalogModel) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const def = providerDef(providerKey);
  const label = providerLabel(providerKey);
  // Free/paid split is computed live from the data, not a hardcoded per-provider
  // description - works identically for every one of the ~50+ real providers.
  const sub = `${models.filter((m) => m.free).length} free · ${models.filter((m) => !m.free).length} paid`;

  const visible = showAll ? models : models.slice(0, CHIP_CAP);
  const hidden = models.length - visible.length;

  return (
    <div className={`glass rounded-2xl border p-4 shadow-lg ${def.border} ${def.glow}`}>
      {/* provider header */}
      <div className="mb-3 flex items-center justify-between gap-2">
        <button
          onClick={() => setCollapsed((c) => !c)}
          className="flex items-center gap-2 text-left"
        >
          <span className={`readout ${def.labelColor}`}>{collapsed ? "▸" : "▾"}</span>
          <span className={`font-display text-sm font-semibold tracking-wide ${def.labelColor}`}>
            {label}
          </span>
          <span className="readout text-[var(--muted)]">{sub}</span>
        </button>
        <span className="readout text-[var(--muted)]">{models.length} models</span>
      </div>

      {/* model chips */}
      {!collapsed && (
        <>
          <div className="flex flex-wrap gap-1.5">
            {visible.map((m) => {
              const elo = m.benchmark?.best_elo ?? null;
              const isComparing = compareIds.includes(m.id);
              return (
                <button
                  key={m.id}
                  onClick={() => onSelect(m)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[0.65rem] font-mono transition-all hover:brightness-125 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]/60 ${
                    selectedId === m.id
                      ? `${def.badge} border-current ring-1 ring-inset ring-white/10`
                      : isComparing
                        ? "border-[var(--accent)]/50 bg-[var(--accent)]/10 text-[var(--text)]"
                        : "border-[var(--line)] bg-white/[0.03] text-[var(--muted)] hover:border-[var(--line-strong)] hover:text-[var(--text)]"
                  }`}
                  title={m.id}
                >
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleCompare(m);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.stopPropagation();
                        e.preventDefault();
                        onToggleCompare(m);
                      }
                    }}
                    className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] text-[0.55rem] leading-none ring-1 ${
                      isComparing
                        ? "bg-[var(--accent)] text-black ring-[var(--accent)]"
                        : "text-transparent ring-[var(--line-strong)] hover:ring-[var(--accent)]/60"
                    }`}
                    title={isComparing ? "remove from compare" : "add to compare"}
                    aria-label={isComparing ? `Remove ${m.display_name} from compare` : `Add ${m.display_name} to compare`}
                  >
                    ✓
                  </span>
                  <span className="max-w-[14rem] truncate">{m.display_name}</span>
                  <span className="text-[0.55rem] text-[var(--muted)]">{fmtCtx(m.context_window)}</span>
                  {modalityIcons(m.input_modalities).map((icon, i) => (
                    <span key={i} className="text-[0.55rem]" title={m.input_modalities?.join(", ")}>
                      {icon}
                    </span>
                  ))}
                  {m.tools && (
                    <span
                      className="rounded bg-amber-500/20 px-1 text-[0.5rem] font-sans text-amber-400"
                      title="tool-calling supported"
                    >
                      T
                    </span>
                  )}
                  {m.reasoning && (
                    <span
                      className="rounded bg-violet-500/20 px-1 text-[0.5rem] font-sans text-violet-300"
                      title="reasoning supported"
                    >
                      R
                    </span>
                  )}
                  {elo !== null && (
                    <span
                      className="rounded bg-cyan-500/15 px-1 text-[0.5rem] font-sans text-cyan-300"
                      title={`best ELO ${elo}${m.benchmark?.best_rank ? ` · rank #${m.benchmark.best_rank}` : ""}`}
                    >
                      {elo}{m.benchmark?.best_rank ? ` #${m.benchmark.best_rank}` : ""}
                    </span>
                  )}
                  <span
                    className={`rounded px-1 text-[0.5rem] font-sans ${
                      m.free
                        ? "bg-green-500/20 text-green-400"
                        : "bg-zinc-500/10 text-zinc-400"
                    }`}
                  >
                    {m.free ? "free" : fmtPrice(m.input_per_mtok)}
                  </span>
                </button>
              );
            })}
          </div>
          {hidden > 0 && (
            <button
              onClick={() => setShowAll(true)}
              className="readout mt-2 text-[var(--accent)] hover:underline"
            >
              + {hidden} more
            </button>
          )}
          {showAll && models.length > CHIP_CAP && (
            <button
              onClick={() => setShowAll(false)}
              className="readout mt-2 ml-3 text-[var(--muted)] hover:underline"
            >
              collapse
            </button>
          )}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Controls bar (sort + filters + refresh)
// ---------------------------------------------------------------------------

const SORT_LABEL: Record<CatalogSortKey, string> = {
  benchmark: "ELO",
  price: "input $",
  output_price: "output $",
  context: "context",
  newest: "newest",
  name: "name",
};

const PRICE_BUCKET_LABEL: Record<PriceBucket, string> = {
  any: "any price",
  free: "free",
  under1: "< $1",
  under5: "< $5",
};

const CONTEXT_BUCKET_LABEL: Record<ContextBucket, string> = {
  any: "any context",
  "32k": "≥32K",
  "128k": "≥128K",
  "1m": "≥1M",
};

// Capability facets derived straight from supported_parameters / flags - NOT
// an invented "category" taxonomy (OpenRouter's API has no category field).
const CAPABILITY_OPTIONS: { key: string; label: string }[] = [
  { key: "tools", label: "tools" },
  { key: "reasoning", label: "reasoning" },
  { key: "structured_output", label: "structured output" },
];

function ControlsBar({
  filters,
  setFilters,
  sort,
  setSort,
  availableProviders,
  availableInputModalities,
  availableOutputModalities,
  orMeta,
  onRefresh,
  refreshing,
  shown,
  total,
  onClearAll,
  activeFilterCount,
}: {
  filters: ModelFilters;
  setFilters: (updater: (prev: ModelFilters) => ModelFilters) => void;
  sort: CatalogSortKey;
  setSort: (s: CatalogSortKey) => void;
  availableProviders: { id: string; count: number }[];
  availableInputModalities: string[];
  availableOutputModalities: string[];
  orMeta: OrMeta | undefined;
  onRefresh: () => void;
  refreshing: boolean;
  shown: number;
  total: number;
  onClearAll: () => void;
  activeFilterCount: number;
}) {
  const [providersExpanded, setProvidersExpanded] = useState(false);

  const toggleInSet = (key: keyof ModelFilters, value: string) => {
    setFilters((prev) => {
      const cur = (prev[key] as string[] | undefined) ?? [];
      const next = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
      return { ...prev, [key]: next };
    });
  };

  const visibleProviders = providersExpanded ? availableProviders : availableProviders.slice(0, 16);

  return (
    <div className="glass flex flex-col gap-3 rounded-2xl border border-[var(--line)] p-4 shadow-lg">
      {/* search + sort + count/refresh */}
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="text"
          value={filters.search ?? ""}
          onChange={(e) => setFilters((prev) => ({ ...prev, search: e.target.value }))}
          placeholder="search name, id, provider, description…"
          className="min-w-[16rem] flex-1 rounded-lg border border-[var(--line)] bg-white/[0.03] px-3 py-1.5 font-mono text-[0.7rem] text-[var(--text)] placeholder:text-[var(--muted)] focus:border-[var(--accent)]/60 focus:outline-none"
        />
        <div className="flex items-center gap-1.5">
          <span className="readout text-[var(--muted)]">sort</span>
          {(Object.keys(SORT_LABEL) as CatalogSortKey[]).map((k) => (
            <button
              key={k}
              onClick={() => setSort(k)}
              className={`rounded-lg border px-2.5 py-1 text-[0.65rem] font-mono transition-colors ${
                sort === k
                  ? "border-[var(--accent)]/60 bg-[var(--accent)]/10 text-[var(--text)]"
                  : "border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]"
              }`}
            >
              {SORT_LABEL[k]}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-3">
          <span className="readout text-[var(--muted)]">
            {shown} / {total} shown
          </span>
          {orMeta && (
            <span
              className={`readout ${orMeta.stale ? "text-amber-400" : "text-[var(--muted)]"}`}
              title={orMeta.error ?? undefined}
            >
              OR: {orMeta.count} · {fmtWhen(orMeta.fetched_at)}
              {orMeta.stale ? " · stale" : ""}
              {orMeta.error ? " · fetch failed" : ""}
            </span>
          )}
          <button
            onClick={onRefresh}
            disabled={refreshing}
            className="rounded-lg border border-[var(--line)] px-3 py-1 text-[0.65rem] font-mono text-[var(--muted)] transition-colors hover:border-[var(--line-strong)] hover:text-[var(--text)] disabled:opacity-40"
          >
            {refreshing ? "refreshing…" : "↻ refresh"}
          </button>
        </div>
      </div>

      {/* price + context buckets, free-only, benchmarked-only */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1.5">
          <span className="readout text-[var(--muted)]">price</span>
          {(Object.keys(PRICE_BUCKET_LABEL) as PriceBucket[]).map((b) => (
            <button
              key={b}
              onClick={() => setFilters((prev) => ({ ...prev, priceBucket: b }))}
              className={`rounded-lg border px-2.5 py-1 text-[0.65rem] font-mono transition-colors ${
                (filters.priceBucket ?? "any") === b
                  ? "border-[var(--accent)]/60 bg-[var(--accent)]/10 text-[var(--text)]"
                  : "border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]"
              }`}
            >
              {PRICE_BUCKET_LABEL[b]}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <span className="readout text-[var(--muted)]">context</span>
          {(Object.keys(CONTEXT_BUCKET_LABEL) as ContextBucket[]).map((b) => (
            <button
              key={b}
              onClick={() => setFilters((prev) => ({ ...prev, contextBucket: b }))}
              className={`rounded-lg border px-2.5 py-1 text-[0.65rem] font-mono transition-colors ${
                (filters.contextBucket ?? "any") === b
                  ? "border-[var(--accent)]/60 bg-[var(--accent)]/10 text-[var(--text)]"
                  : "border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]"
              }`}
            >
              {CONTEXT_BUCKET_LABEL[b]}
            </button>
          ))}
        </div>
        <FilterToggle
          label="free only"
          on={!!filters.freeOnly}
          onClick={() => setFilters((prev) => ({ ...prev, freeOnly: !prev.freeOnly }))}
        />
        <FilterToggle
          label="benchmarked only"
          on={!!filters.benchmarkedOnly}
          onClick={() => setFilters((prev) => ({ ...prev, benchmarkedOnly: !prev.benchmarkedOnly }))}
        />
        {activeFilterCount > 0 && (
          <button onClick={onClearAll} className="readout ml-auto text-[var(--muted)] hover:underline">
            clear all ({activeFilterCount})
          </button>
        )}
      </div>

      {/* capabilities (tools/reasoning/structured output - derived from supported_parameters) */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="readout text-[var(--muted)]">capabilities</span>
        {CAPABILITY_OPTIONS.map((c) => (
          <FilterToggle
            key={c.key}
            label={c.label}
            on={(filters.capabilities ?? []).includes(c.key)}
            onClick={() => toggleInSet("capabilities", c.key)}
          />
        ))}
      </div>

      {/* modality - input (vision/audio/file/video are facets of this) + output */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="readout text-[var(--muted)]">input modality</span>
        {availableInputModalities.map((mod) => (
          <FilterToggle
            key={mod}
            label={`${MODALITY_ICON[mod] ?? mod} ${mod}`}
            on={(filters.inputModalities ?? []).includes(mod)}
            onClick={() => toggleInSet("inputModalities", mod)}
          />
        ))}
        {availableOutputModalities.length > 0 && (
          <>
            <span className="readout ml-3 text-[var(--muted)]">output</span>
            {availableOutputModalities.map((mod) => (
              <FilterToggle
                key={mod}
                label={`${MODALITY_ICON[mod] ?? mod} ${mod}`}
                on={(filters.outputModalities ?? []).includes(mod)}
                onClick={() => toggleInSet("outputModalities", mod)}
              />
            ))}
          </>
        )}
      </div>

      {/* provider (real, id-derived - ~50 distinct), multi-select */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="readout text-[var(--muted)]">provider</span>
        {visibleProviders.map((p) => (
          <FilterToggle
            key={p.id}
            label={`${providerLabel(p.id)} (${p.count})`}
            on={(filters.providers ?? []).includes(p.id)}
            onClick={() => toggleInSet("providers", p.id)}
          />
        ))}
        {availableProviders.length > 16 && (
          <button
            onClick={() => setProvidersExpanded((v) => !v)}
            className="readout text-[var(--accent)] hover:underline"
          >
            {providersExpanded ? "show fewer" : `+ ${availableProviders.length - 16} more`}
          </button>
        )}
      </div>
    </div>
  );
}

function FilterToggle({
  label,
  on,
  onClick,
}: {
  label: string;
  on: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[0.65rem] font-mono transition-colors ${
        on
          ? "border-green-500/50 bg-green-500/10 text-green-400"
          : "border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]"
      }`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${on ? "bg-green-400" : "bg-[var(--muted)]"}`}
      />
      {label}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Routing toggle (kept as-is, sourced from runtime.json)
// ---------------------------------------------------------------------------

function RoutingToggle({
  config,
  onToggle,
  saving,
}: {
  config: RuntimeConfig | null;
  onToggle: () => void;
  saving: boolean;
}) {
  const isFree =
    config?.free_model_primary === true || config?.free_model_primary === "openrouter";
  const label = isFree ? "OpenRouter Free" : "Claude";
  const sub = isFree
    ? "Distillation/summarisation via OpenRouter first"
    : "Claude subscription first";

  return (
    <div className="glass rounded-2xl border border-[var(--line)] p-5 shadow-lg">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <div className="font-display text-sm tracking-wide text-[var(--text)]">
            Primary routing
          </div>
          <div className="readout mt-0.5 text-[var(--muted)]">free_model_primary</div>
        </div>
        <button
          onClick={onToggle}
          disabled={saving || config === null}
          className={`relative inline-flex h-6 w-11 items-center rounded-full border transition-colors disabled:opacity-40 ${
            isFree
              ? "border-purple-500/40 bg-purple-500/20"
              : "border-cyan-500/40 bg-cyan-500/20"
          }`}
          aria-label="Toggle primary model"
        >
          <span
            className={`inline-block h-4 w-4 rounded-full transition-transform ${
              isFree ? "translate-x-6 bg-purple-400" : "translate-x-1 bg-cyan-400"
            }`}
          />
        </button>
      </div>

      <div className="flex items-center gap-2">
        <span
          className={`h-1.5 w-1.5 rounded-full ${isFree ? "bg-purple-400" : "bg-cyan-400"}`}
        />
        <span className="text-sm text-[var(--text)]">{label}</span>
        {config?.claude_capped && (
          <span className="ml-auto rounded-md bg-amber-500/10 px-2 py-0.5 text-[0.6rem] text-amber-400">
            claude capped
          </span>
        )}
      </div>
      <p className="readout mt-1.5 text-[var(--muted)]">{sub}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Per-agent assignment table (from catalog pantheon_recommendations)
// ---------------------------------------------------------------------------

type AgentRow = {
  name: string;
  status: string;
  role: string;
  color: string;
};

function ChainChip({ value, label }: { value: string; label: string }) {
  const colors: Record<string, string> = {
    PRIMARY: "bg-cyan-500/10 text-cyan-400",
    CAPPED: "bg-purple-500/10 text-purple-400",
    LOCAL: "bg-green-500/10 text-green-400",
    PAID: "bg-amber-500/10 text-amber-400",
  };
  return (
    <div className="flex items-start gap-1.5 min-w-0">
      <span
        className={`shrink-0 rounded px-1 py-0.5 text-[0.5rem] font-sans font-semibold uppercase ${colors[label] ?? "bg-white/5 text-[var(--muted)]"}`}
      >
        {label}
      </span>
      <span className="font-mono text-[0.6rem] text-[var(--muted)] truncate">{value}</span>
    </div>
  );
}

function routeText(entry: RouteEntry | undefined): string {
  if (!entry) return "";
  if (entry.provider === "defer") return "deferred while capped";
  return entry.model ? `${entry.provider} · ${entry.model}` : entry.provider;
}

function AgentTable({
  agents,
  routes,
  onSelectAgent,
}: {
  agents: AgentRow[];
  routes: Record<string, AgentRouteInfo>;
  onSelectAgent?: (name: string) => void;
}) {
  return (
    <div className="glass rounded-2xl border border-[var(--line)] shadow-lg">
      <div className="border-b border-[var(--line)] px-5 py-3">
        <span className="font-display text-sm tracking-wide text-[var(--text)]">
          Agent assignments
        </span>
        <span className="readout ml-2 text-[var(--muted)]">{agents.length} agents</span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--line)]">
              <th className="readout px-5 py-2 text-left font-normal text-[var(--muted)]">Agent</th>
              <th className="readout px-5 py-2 text-left font-normal text-[var(--muted)]">Role</th>
              <th className="readout px-5 py-2 text-left font-normal text-[var(--muted)]">Fallback chain</th>
            </tr>
          </thead>
          <tbody>
            {agents.map((g, i) => {
              const route = routes[g.name.toLowerCase()];
              return (
                <tr
                  key={g.name}
                  onClick={() => onSelectAgent?.(g.name)}
                  className={`border-b border-[var(--line)]/40 transition-colors last:border-0 hover:bg-white/[0.04] ${
                    onSelectAgent ? "cursor-pointer" : ""
                  } ${i % 2 === 0 ? "" : "bg-white/[0.01]"}`}
                >
                  <td className="px-5 py-2.5">
                    <div className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 flex-shrink-0 rounded-full"
                        style={{ backgroundColor: g.color }}
                      />
                      <span className="font-display text-xs tracking-wide text-[var(--text)]">
                        {g.name}
                      </span>
                      {g.status !== "CORE" && g.status !== "coordinator" && (
                        <span className="readout rounded px-1 py-0.5 !text-[0.45rem] text-[var(--muted)] ring-1 ring-[var(--line)]">
                          {g.status}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-5 py-2.5">
                    <span className="text-xs text-[var(--muted)]">{g.role}</span>
                  </td>
                  <td className="px-5 py-2.5">
                    <div className="flex flex-col gap-1 min-w-0">
                      {route ? (
                        <>
                          <ChainChip
                            label={route.capped ? "CAPPED" : "PRIMARY"}
                            value={`${routeText(route.effective)} (active)`}
                          />
                          {route.capped ? (
                            <ChainChip label="NORMAL" value={`${routeText(route.normal)} once uncapped`} />
                          ) : (
                            <ChainChip label="CAPPED" value={routeText(route.cappedFallback)} />
                          )}
                        </>
                      ) : (
                        <span className="text-[0.6rem] font-mono text-[var(--muted)]">not routed</span>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main view
// ---------------------------------------------------------------------------

export function ModelsView({ onSelectAgent }: { onSelectAgent?: (name: string) => void } = {}) {
  const [catalog, setCatalog] = useState<CatalogData | null>(null);
  const [config, setConfig] = useState<RuntimeConfig | null>(null);
  const [agents, setAgents] = useState<AgentRow[]>([]);
  const [routes, setRoutes] = useState<Record<string, AgentRouteInfo>>({});
  const [selectedModel, setSelectedModel] = useState<CatalogModel | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);

  // Live per-agent routing (g-025), polled independently of the free/Claude
  // toggle below. Note: that toggle writes `free_model_primary` (a separate
  // summarization-path setting) - it does NOT drive per-agent spawn routing,
  // which is gated by `claude_capped` (set by the cap-detection watcher).
  // Polling (rather than wiring this to the toggle) reflects that honestly:
  // the table updates when the *real* cap state changes, not on this click.
  useEffect(() => {
    const fetchRoutes = () => {
      fetch("/api/models/routing")
        .then((r) => r.json())
        .then((d: { routes?: Record<string, AgentRouteInfo> }) => setRoutes(d.routes ?? {}))
        .catch(() => {});
    };
    fetchRoutes();
    const id = setInterval(fetchRoutes, 15_000);
    return () => clearInterval(id);
  }, []);

  // controls
  const [sort, setSort] = useState<CatalogSortKey>("benchmark");
  const [filters, setFilters] = useState<ModelFilters>({});
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    fetch("/api/models/catalog")
      .then((r) => r.json())
      .then((d: CatalogData) => setCatalog(d))
      .catch(() => setError("catalog unreadable"));

    fetch("/api/models/config")
      .then((r) => r.json())
      .then(setConfig)
      .catch(() => setError("config unreadable"));

    fetch("/api/agents")
      .then((r) => r.json())
      .then((d) => {
        const rows: AgentRow[] = (d.agents ?? []).map(
          (g: { name: string; status: string; role: string; color: string }) => ({
            name: g.name,
            status: g.status,
            role: g.role,
            color: g.color,
          }),
        );
        setAgents(rows);
      })
      .catch(() => {});
  }, []);

  const handleToggle = async () => {
    if (!config || saving) return;
    const isFree =
      config.free_model_primary === true || config.free_model_primary === "openrouter";
    const next = isFree ? "claude" : "openrouter";
    setSaving(true);
    setError("");
    try {
      const r = await fetch("/api/models/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ free_model_primary: next }),
      });
      if (!r.ok) throw new Error(await r.text());
      const updated: RuntimeConfig = await r.json();
      setConfig(updated);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const r = await fetch("/api/models/catalog/refresh", { method: "POST" });
      const d: CatalogData = await r.json();
      if (d && d.models) setCatalog(d);
    } catch {
      setError("refresh failed");
    } finally {
      setRefreshing(false);
    }
  };

  // Facet option lists - derived from the FULL catalog (not the filtered
  // view) so a facet doesn't disappear just because another filter narrowed
  // the result set. All computed straight from live data, nothing hardcoded.
  const { availableProviders, availableInputModalities, availableOutputModalities } = useMemo(() => {
    const all = catalog?.models ?? [];
    const providerCounts = new Map<string, number>();
    const inMods = new Set<string>();
    const outMods = new Set<string>();
    for (const m of all) {
      providerCounts.set(m.provider, (providerCounts.get(m.provider) ?? 0) + 1);
      for (const mod of m.input_modalities ?? []) inMods.add(mod);
      for (const mod of m.output_modalities ?? []) outMods.add(mod);
    }
    const providers = [...providerCounts.entries()]
      .map(([id, count]) => ({ id, count }))
      .sort((a, b) => b.count - a.count);
    return {
      availableProviders: providers,
      availableInputModalities: [...inMods].sort(),
      availableOutputModalities: [...outMods].sort(),
    };
  }, [catalog]);

  // Apply filters + sort, then group by (real) provider.
  const { orderedProviders, providerGroups, shown, total } = useMemo(() => {
    const all = catalog?.models ?? [];
    const filtered = filterModels(all, filters);
    const sorted = sortCatalogModels(filtered, sort);

    const groups: Record<string, CatalogModel[]> = {};
    for (const model of sorted) {
      (groups[model.provider] ??= []).push(model);
    }
    const known = KNOWN_PROVIDER_ORDER.filter((p) => groups[p]?.length);
    const rest = Object.keys(groups)
      .filter((p) => !KNOWN_PROVIDER_ORDER.includes(p) && p !== "ollama")
      .sort((a, b) => groups[b].length - groups[a].length);
    const ordered = [...known, ...rest, ...(groups["ollama"]?.length ? ["ollama"] : [])];

    return {
      orderedProviders: ordered,
      providerGroups: groups,
      shown: filtered.length,
      total: all.length,
    };
  }, [catalog, filters, sort]);

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (filters.search) n++;
    if (filters.freeOnly) n++;
    if (filters.benchmarkedOnly) n++;
    if (filters.priceBucket && filters.priceBucket !== "any") n++;
    if (filters.contextBucket && filters.contextBucket !== "any") n++;
    n += filters.capabilities?.length ?? 0;
    n += filters.inputModalities?.length ?? 0;
    n += filters.outputModalities?.length ?? 0;
    n += filters.providers?.length ?? 0;
    return n;
  }, [filters]);

  const compareModels = useMemo(() => {
    const all = catalog?.models ?? [];
    const byId = new Map(all.map((m) => [m.id, m]));
    return compareIds.map((id) => byId.get(id)).filter((m): m is CatalogModel => !!m);
  }, [catalog, compareIds]);

  const toggleCompare = (m: CatalogModel) => {
    setCompareIds((prev) => {
      if (prev.includes(m.id)) return prev.filter((id) => id !== m.id);
      if (prev.length >= MAX_COMPARE) return prev;
      return [...prev, m.id];
    });
  };
  const removeCompare = (id: string) => {
    setCompareIds((prev) => prev.filter((x) => x !== id));
    if (compareModels.length <= 2) setCompareOpen(false);
  };
  const clearCompare = () => {
    setCompareIds([]);
    setCompareOpen(false);
  };

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto p-6 pb-20">
      {/* header */}
      <div className="section-head">
        <h1 className="section-title">Models</h1>
        <span className="readout text-[var(--muted)]">
          catalog · routing · assignments
        </span>
        {catalog && (
          <span className="readout ml-auto text-[var(--muted)]">
            {total} models · {orderedProviders.length} providers
          </span>
        )}
        <span className="rule" />
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-400">
          {error}
        </div>
      )}

      {/* controls */}
      {catalog && (
        <ControlsBar
          filters={filters}
          setFilters={setFilters}
          sort={sort}
          setSort={setSort}
          availableProviders={availableProviders}
          availableInputModalities={availableInputModalities}
          availableOutputModalities={availableOutputModalities}
          orMeta={catalog.or_meta}
          onRefresh={handleRefresh}
          refreshing={refreshing}
          shown={shown}
          total={total}
          onClearAll={() => setFilters({})}
          activeFilterCount={activeFilterCount}
        />
      )}

      {/* comparison table (opened from the compare tray) */}
      {compareOpen && compareModels.length >= 2 && (
        <CompareTable
          models={compareModels}
          onRemove={removeCompare}
          onClose={() => setCompareOpen(false)}
        />
      )}

      {/* model detail (inline, shown when a model is selected) */}
      {selectedModel && (
        <ModelDetail
          model={selectedModel}
          onClose={() => setSelectedModel(null)}
          onToggleCompare={toggleCompare}
          inCompare={compareIds.includes(selectedModel.id)}
        />
      )}

      {/* provider sections */}
      {catalog ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {orderedProviders.map((key) => (
            <ProviderSection
              key={key}
              providerKey={key}
              models={providerGroups[key]}
              onSelect={(m) =>
                setSelectedModel((prev) => (prev?.id === m.id ? null : m))
              }
              selectedId={selectedModel?.id ?? null}
              compareIds={compareIds}
              onToggleCompare={toggleCompare}
            />
          ))}
        </div>
      ) : (
        <div className="glass rounded-2xl border border-[var(--line)] px-5 py-8 text-center">
          <span className="readout text-[var(--muted)]">loading catalog…</span>
        </div>
      )}

      {/* routing toggle */}
      <RoutingToggle config={config} onToggle={handleToggle} saving={saving} />

      {/* agent assignments */}
      {agents.length > 0 && (
        <AgentTable
          agents={agents}
          routes={routes}
          onSelectAgent={onSelectAgent}
        />
      )}
      {agents.length === 0 && (
        <div className="glass rounded-2xl border border-[var(--line)] px-5 py-8 text-center">
          <span className="readout text-[var(--muted)]">loading agent assignments…</span>
        </div>
      )}

      {/* compare tray (sticky, appears once at least one model is added) */}
      <CompareTray
        models={compareModels}
        onRemove={removeCompare}
        onClear={clearCompare}
        onOpen={() => setCompareOpen(true)}
      />
    </div>
  );
}
