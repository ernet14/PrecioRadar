import type { Metadata } from "next";
import { Container } from "@/components/layout/Container";
import { TrackOnMount } from "@/components/analytics/TrackOnMount";
import { TrackingFeedback } from "@/components/product/TrackingFeedback";
import { ProgressiveSearchClient } from "@/components/search/ProgressiveSearchClient";
import { SearchForm } from "@/components/search/SearchForm";
import { Badge } from "@/components/ui/Badge";
import { loggedTerms } from "@/lib/searchTerms";
import { getCurrentUser } from "@/lib/supabase/auth";
import { detectInputType } from "@/lib/utils";
import { recordSearchSignals } from "@/services/searchLearningService";
import { getSearchLogCategorySlug } from "@/services/searchLogService";
import { searchProducts } from "@/services/searchService";
import { getTrackingOverviewForUser } from "@/services/trackedProductService";
import type { SearchResult } from "@/types";

type BuscarPageProps = {
  searchParams: Promise<{ q?: string | string[]; tracking?: string | string[]; from?: string | string[] }>;
};

export const metadata: Metadata = {
  title: "Buscar productos y comparar precios",
  description:
    "Buscá productos, compará ofertas por tienda y revisá recomendaciones de precio en PrecioRadar.",
  alternates: { canonical: "/buscar" },
  robots: { follow: true, index: false },
};

const detectedTypeLabels: Record<SearchResult["detectedType"], string> = {
  text: "Texto / EAN",
  url: "URL",
  mercadolibre_url: "URL MercadoLibre",
};

function getQueryValue(value: string | string[] | undefined) {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

export default async function BuscarPage({ searchParams }: BuscarPageProps) {
  const params = await searchParams;
  const query = getQueryValue(params.q).trim().slice(0, 600);
  const trackingStatus = getQueryValue(params.tracking);
  const correctedFrom = getQueryValue(params.from).trim().slice(0, 120) || null;
  const inputType = query ? detectInputType(query) : "text";
  const isUrlQuery = inputType !== "text";

  // Para texto/EAN respondemos primero con el catálogo guardado (sin bloquear
  // la página por tiendas lentas) y el cliente completa con tiendas en vivo.
  // Para URLs pegadas resolvemos directamente en SSR para mostrar el producto.
  const initialScope = isUrlQuery ? "core" : "catalog";
  const result = await searchProducts(query, { scope: initialScope });
  const shouldFetchLive = Boolean(query) && !isUrlQuery;
  const searchTerm = result.comparisonQuery ?? loggedTerms(query);
  const user = await getCurrentUser();

  if (query && !shouldFetchLive) {
    const allItems = [...result.exactMatches, ...result.similarMatches];
    const singleStoreSlugs = allItems
      .filter((item) => {
        const stores = new Set(item.product.offers.filter((o) => o.available).map((o) => o.storeId));
        return stores.size === 1 && item.product.slug;
      })
      .map((item) => ({ slug: item.product.slug, name: item.product.name }));

    await recordSearchSignals({
      categorySlug: getSearchLogCategorySlug(result),
      detectedType: result.detectedType,
      query: searchTerm,
      resultsCount: result.total,
      userId: user?.id ?? null,
      matchedSlugs: allItems.map((i) => i.product.slug).filter(Boolean),
      singleStoreSlugs,
      externalHosts: (result.webLinks ?? []).map((w) => w.host),
      appliedSynonym: result.appliedSynonym ?? null,
      correctedFrom,
    }).catch(() => {});
  }

  const trackingOverview = await getTrackingOverviewForUser(user?.id);
  const returnTo = searchTerm ? `/buscar?q=${encodeURIComponent(searchTerm)}` : "/buscar";

  return (
    <main className="bg-section-soft py-10 text-slate-950">
      {query ? (
        <TrackOnMount
          event="search"
          params={{
            search_term: searchTerm,
            results_count: result.exactMatches.length + result.similarMatches.length,
          }}
        />
      ) : null}
      <Container className="space-y-8">
        <section className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_18px_50px_-20px_rgba(15,23,42,0.18)] md:p-8">
          <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-2xl">
              <Badge variant="brand">Búsqueda</Badge>
              <h1 className="mt-4 text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl">
                Resultados de búsqueda
              </h1>
              <p className="mt-3 text-base leading-7 text-slate-600">
                Mostramos primero el catálogo guardado y sumamos ofertas verificadas en vivo sin bloquear la página.
              </p>
            </div>
            <div className="inline-flex items-center gap-2 rounded-lg border border-indigo-100 bg-indigo-50 px-3 py-2 text-sm font-medium text-indigo-700">
              <span aria-hidden className="inline-block size-1.5 rounded-full bg-indigo-500" />
              Tipo detectado: {detectedTypeLabels[result.detectedType]}
            </div>
          </div>

          <div className="mt-6">
            <SearchForm
              defaultValue={query}
              helperText="Escribí un producto, marca, código EAN o pegá el enlace de una publicación (ej. Mercado Libre, Cetrogar, Gezatek)."
              id="buscar-search"
              key={query}
              variant="hero"
            />
          </div>
        </section>

        <TrackingFeedback status={trackingStatus} />

        <ProgressiveSearchClient
          correctedFrom={correctedFrom}
          initialResult={result}
          key={`${query}:${initialScope}`}
          query={query}
          returnTo={returnTo}
          shouldFetchLive={shouldFetchLive}
          trackingOverview={trackingOverview}
        />
      </Container>
    </main>
  );
}
