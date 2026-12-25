import { readFileSync } from "node:fs";
import { paths } from "@/lib/paths";
import {
  refreshOrCache,
  isStale,
  mergeCatalog,
  type CatalogModel,
} from "@/lib/openrouterCatalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Force a live re-fetch of the OpenRouter catalog. On failure the previous cache
// is preserved and returned with an `error` note (status stays 200 so the UI can
// still render the stale data plus a "last-updated / stale" affordance).
export async function POST() {
  try {
    const curated = JSON.parse(readFileSync(paths.modelsCatalog, "utf-8"));
    const { cache, error } = await refreshOrCache();
    const orModels: CatalogModel[] = cache?.models ?? [];
    const merged = mergeCatalog(curated.models ?? [], orModels);

    return Response.json({
      ...curated,
      models: merged,
      or_meta: {
        fetched_at: cache?.fetched_at ?? null,
        count: orModels.length,
        stale: isStale(cache),
        error: error ?? null,
      },
    });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
