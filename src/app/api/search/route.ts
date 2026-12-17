import { type NextRequest } from "next/server";
import { rateLimit } from "@/lib/ratelimit";
import { getCurrentUser } from "@/lib/supabase/auth";
import { loggedTerms } from "@/lib/searchTerms";
import { getSearchLogCategorySlug } from "@/services/searchLogService";
import { recordSearchSignals } from "@/services/searchLearningService";
import { searchProducts } from "@/services/searchService";
import type { SearchScope } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

function parseScope(raw: string | null): SearchScope {
  if (raw === "catalog" || raw === "core" || raw === "all") return raw;
  return "core";
}

export async function GET(request: NextRequest) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "anonymous";
  const { success } = await rateLimit("search", ip);
  if (!success) {
    return Response.json(
      { error: "Demasiadas búsquedas seguidas. Esperá unos segundos." },
      { status: 429, headers: { "Cache-Control": "no-store" } },
    );
  }

  const query = (request.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 600);
  const scope = parseScope(request.nextUrl.searchParams.get("scope"));
  const correctedFrom = (request.nextUrl.searchParams.get("from") ?? "").trim().slice(0, 120) || null;

  if (!query) {
    return Response.json(
      { error: "Ingresá un término o enlace para buscar." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const result = await searchProducts(query, { scope });

  if (scope !== "catalog") {
    const user = await getCurrentUser().catch(() => null);
    const searchTerm = result.comparisonQuery ?? loggedTerms(query);
    const allItems = [...result.exactMatches, ...result.similarMatches];
    const singleStoreSlugs = allItems
      .filter((item) => {
        const stores = new Set(item.product.offers.filter((o) => o.available).map((o) => o.storeId));
        return stores.size === 1 && item.product.slug;
      })
      .map((item) => ({ slug: item.product.slug, name: item.product.name }));

    await Promise.race([
      recordSearchSignals({
        query: searchTerm,
        detectedType: result.detectedType,
        resultsCount: result.total,
        categorySlug: getSearchLogCategorySlug(result),
        userId: user?.id ?? null,
        matchedSlugs: allItems.map((i) => i.product.slug).filter(Boolean),
        singleStoreSlugs,
        externalHosts: (result.webLinks ?? []).map((w) => w.host),
        appliedSynonym: result.appliedSynonym ?? null,
        correctedFrom,
      }),
      new Promise<void>((resolve) => setTimeout(resolve, 1500)),
    ]).catch(() => {});
  }

  return Response.json(result, {
    headers: {
      "Cache-Control": scope === "catalog" ? "public, s-maxage=30, stale-while-revalidate=60" : "no-store",
    },
  });
}
