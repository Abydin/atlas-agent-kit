import { readFileSync } from "node:fs";
import { paths } from "@/lib/paths";
import {
  readOrCache,
  refreshOrCache,
  isStale,
  mergeCatalog,
  type CatalogModel,
  type OrCache,
} from "@/lib/openrouterCatalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const curated = JSON.parse(readFileSync(paths.modelsCatalog, "utf-8"));

    let cache: OrCache | null = readOrCache();
    let error: string | undefined;
    // First-ever load with no cache on disk: try one inline fetch so the page
    // isn't empty of OpenRouter data. A failure here degrades gracefully to
    // curated-only, never a thrown catalog.
    if (!cache) {
      const r = await refreshOrCache();
      cache = r.cache;
      error = r.error;
    }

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
