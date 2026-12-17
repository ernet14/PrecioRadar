"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import { OutboundOfferLink } from "@/components/analytics/OutboundOfferLink";
import { OfferPriceMeta } from "@/components/product/OfferPriceMeta";
import { TrackProductButton } from "@/components/product/TrackProductButton";
import { ExploreWeb } from "@/components/search/ExploreWeb";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { SafeProductImage } from "@/components/ui/SafeProductImage";
import { computeEquivalentSavings } from "@/lib/pricing";
import { formatCurrencyARS, formatDate } from "@/lib/utils";
import type { TrackingOverview } from "@/services/trackedProductService";
import type { ProductOffer, SearchResult, SearchResultItem } from "@/types";

type SortMode = "relevance" | "price_asc" | "price_desc" | "savings_desc";

type ProgressiveSearchClientProps = {
  correctedFrom?: string | null;
  initialResult: SearchResult;
  query: string;
  returnTo: string;
  shouldFetchLive: boolean;
  trackingOverview: TrackingOverview;
};

const MAX_EXACT_RESULTS = 12;
const MAX_SIMILAR_RESULTS = 6;
const MAX_COMPARE = 3;

const offerGridStyle = {
  "--offer-grid": "minmax(200px, 1fr) 170px 100px 115px 135px",
} as CSSProperties;

function getOfferKey(offer: ProductOffer) {
  if (!offer.externalId || !offer.store?.slug) return null;
  return `${offer.store.slug}:${offer.externalId}`;
}

function buildDemoOutHref(offerKey: string, productSlug: string) {
  const params = new URLSearchParams({ offer: offerKey, product: productSlug });
  return `/api/out?${params.toString()}`;
}

function getItemSavingsAmount(item: SearchResultItem): number {
  const savings = computeEquivalentSavings(
    item.product.offers.map((o) => ({
      storeSlug: o.store?.slug ?? o.storeId,
      storeName: o.store?.name ?? "Tienda",
      price: o.price,
      listPrice: o.listPrice,
      cashPrice: o.cashPrice,
      transferPrice: o.transferPrice,
      available: o.available,
    })),
  );
  return savings?.amount ?? 0;
}

function hasInterestFreeInstallments(item: SearchResultItem): boolean {
  return item.product.offers.some(
    (o) =>
      o.available &&
      o.installmentsInterestFree === true &&
      typeof o.installmentsCount === "number" &&
      o.installmentsCount >= 2,
  );
}

function StatusMessage({ result }: { result: SearchResult }) {
  if (!result.message) return null;

  const isDegraded =
    !result.usedDemoFallback &&
    (result.persistenceStatus === "error" ||
      result.persistenceStatus === "database_unavailable");

  const title =
    result.status === "coming_soon"
      ? "Próximamente"
      : result.status === "unsupported_url"
        ? "URL no soportada"
        : result.status === "mercadolibre_pending"
          ? "Publicación sin verificar"
          : isDegraded
            ? "Fichas temporalmente limitadas"
            : "Estado de búsqueda";

  return (
    <Card
      className={
        isDegraded
          ? "border-amber-200 bg-amber-50 p-5 shadow-none"
          : "border-emerald-100 bg-emerald-50 p-5 shadow-none"
      }
    >
      <p className={`text-sm font-semibold ${isDegraded ? "text-amber-950" : "text-emerald-900"}`}>
        {title}
      </p>
      <p className={`mt-2 leading-7 ${isDegraded ? "text-amber-900/90" : "text-emerald-900/80"}`}>
        {result.message}
      </p>
    </Card>
  );
}

function ResultCard({
  compared,
  compareDisabled,
  item,
  onToggleCompare,
  returnTo,
  trackingOverview,
}: {
  compared: boolean;
  compareDisabled: boolean;
  item: SearchResultItem;
  onToggleCompare: (item: SearchResultItem) => void;
  returnTo: string;
  trackingOverview: TrackingOverview;
}) {
  const offer = item.bestOffer;
  const offersCount = item.product.offers.length;
  const stores = new Set<string>();
  const distinctOffers = item.product.offers.filter((entry) => {
    if (!entry.available || stores.has(entry.storeId)) return false;
    stores.add(entry.storeId);
    return true;
  });
  const topOffers = distinctOffers.slice(0, 4);
  const recommendation = item.product.recommendation;
  const imageUrl = item.product.imageUrl ?? offer?.imageUrl ?? null;

  const savings = computeEquivalentSavings(
    item.product.offers.map((o) => ({
      storeSlug: o.store?.slug ?? o.storeId,
      storeName: o.store?.name ?? "Tienda",
      price: o.price,
      listPrice: o.listPrice,
      cashPrice: o.cashPrice,
      transferPrice: o.transferPrice,
      available: o.available,
    })),
  );

  return (
    <Card className="overflow-hidden border-slate-200 bg-white transition hover:border-indigo-200 hover:shadow-[0_22px_60px_-20px_rgba(79,70,229,0.25)]">
      <div className="grid lg:grid-cols-[260px_1fr]">
        <div className="border-b border-slate-100 bg-slate-50 p-5 lg:border-b-0 lg:border-r">
          <div className="flex h-60 items-center justify-center rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <SafeProductImage alt={item.product.name} src={imageUrl} />
          </div>
          <div className="mt-4 flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs">
            <span className="font-semibold uppercase text-slate-500">Tiendas</span>
            <span className="font-semibold text-slate-950">
              {stores.size} tienda{stores.size === 1 ? "" : "s"} · {offersCount} of.
            </span>
          </div>
          <button
            className={`mt-2 inline-flex h-9 w-full items-center justify-center rounded-lg border px-3 text-xs font-semibold transition ${
              compared
                ? "border-violet-300 bg-violet-600 text-white"
                : compareDisabled
                  ? "cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400"
                  : "border-slate-200 bg-white text-slate-700 hover:border-violet-300 hover:text-violet-700"
            }`}
            disabled={!compared && compareDisabled}
            onClick={() => onToggleCompare(item)}
            type="button"
          >
            {compared ? "En comparador ✓" : "+ Comparar lado a lado"}
          </button>
        </div>

        <div className="min-w-0 p-5 sm:p-6">
          <div className="grid gap-5 xl:grid-cols-[1fr_270px] xl:items-start">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={item.matchType === "exact" ? "success" : "neutral"}>
                  {item.matchType === "exact" ? "Exacto" : "Similar"}
                </Badge>
                {offer?.isDemo ? <Badge variant="brand">Demo</Badge> : null}
                {typeof item.matchConfidence === "number" && stores.size > 1 ? (
                  <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-indigo-700">
                    Coincidencia {item.matchConfidence}%
                  </span>
                ) : null}
                {recommendation?.label ? (
                  <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
                    {recommendation.label}
                  </span>
                ) : null}
              </div>
              <h3 className="mt-3 text-xl font-semibold leading-7 text-slate-950 sm:text-2xl">
                {item.product.slug && item.detailAvailable !== false ? (
                  <Link className="hover:text-indigo-700" href={`/producto/${item.product.slug}`}>
                    {item.product.name}
                  </Link>
                ) : (
                  item.product.name
                )}
              </h3>
              <p className="mt-2 text-sm font-medium text-slate-500">
                {offersCount} oferta{offersCount === 1 ? "" : "s"} en {stores.size} tienda
                {stores.size === 1 ? "" : "s"}.
                {item.product.brand ? ` Marca: ${item.product.brand}.` : ""}
              </p>
              {savings ? (
                <p className="mt-2 inline-flex flex-wrap items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800">
                  Ahorrás {formatCurrencyARS(savings.amount)} ({savings.percentage}%) en{" "}
                  {savings.basisLabel} frente a {savings.comparedStoreName}
                </p>
              ) : null}
            </div>

            <div className="rounded-xl border border-indigo-100 bg-gradient-to-br from-indigo-50 via-white to-emerald-50 p-4 xl:text-right">
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-indigo-700">
                {offersCount > 1 ? "Desde" : "Precio actual"}
              </p>
              <div className="mt-1">
                <OfferPriceMeta
                  align="right"
                  cashPrice={offer?.cashPrice}
                  condition={offer?.condition}
                  freeShipping={offer?.freeShipping}
                  installmentAmount={offer?.installmentAmount}
                  installmentsCount={offer?.installmentsCount}
                  installmentsInterestFree={offer?.installmentsInterestFree}
                  listPrice={offer?.listPrice}
                  price={offer?.price ?? recommendation?.currentPrice ?? 0}
                  priceVerified={offer?.priceVerified}
                  shippingCost={offer?.shippingCost}
                  totalFinancedPrice={offer?.totalFinancedPrice}
                  transferPrice={offer?.transferPrice}
                />
              </div>
              <p className="mt-2 text-xs font-medium text-slate-500">
                {offer?.lastCheckedAt
                  ? `Actualizado ${formatDate(offer.lastCheckedAt)}`
                  : "Actualización pendiente"}
              </p>
            </div>
          </div>

          {topOffers.length > 0 ? (
            <div className="mt-5 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
              <div className="bg-hero-glow px-4 py-3 text-white">
                <div className="flex flex-col gap-0.5 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm font-semibold">Ofertas destacadas</p>
                  <p className="text-xs text-slate-300">
                    Compará condiciones equivalentes. Confirmá envío y cuotas en la tienda.
                  </p>
                </div>
              </div>

              <div
                className="hidden border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-semibold uppercase text-slate-500 lg:grid lg:[grid-template-columns:var(--offer-grid)] lg:items-center lg:gap-2"
                style={offerGridStyle}
              >
                <span>Tienda</span>
                <span className="text-right">Precio / cuotas</span>
                <span>Estado</span>
                <span className="text-center">Oferta</span>
                <span className="text-center">Seguimiento</span>
              </div>

              <div className="divide-y divide-slate-100">
                {topOffers.map((topOffer) => {
                  const offerKey = getOfferKey(topOffer);
                  const storeName = topOffer.store?.name ?? "Tienda";
                  const offerHref =
                    topOffer.isDemo && item.product.slug && offerKey
                      ? buildDemoOutHref(offerKey, item.product.slug)
                      : topOffer.productUrl;

                  return (
                    <div
                      className="grid gap-3 bg-white p-4 lg:[grid-template-columns:var(--offer-grid)] lg:items-center lg:gap-2"
                      key={topOffer.id}
                      style={offerGridStyle}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-sm font-semibold text-indigo-700 ring-1 ring-indigo-100">
                          {storeName.charAt(0)}
                        </div>
                        <div className="min-w-0">
                          <p className="break-words text-sm font-semibold text-slate-950">
                            {storeName}
                          </p>
                          <p className="truncate text-[11px] text-slate-500">
                            {topOffer.lastCheckedAt ? formatDate(topOffer.lastCheckedAt) : "Sin fecha"}
                          </p>
                        </div>
                      </div>

                      <div className="rounded-lg bg-slate-50 px-3 py-2 lg:bg-transparent lg:px-0 lg:py-0">
                        <OfferPriceMeta
                          align="right"
                          cashPrice={topOffer.cashPrice}
                          compact
                          condition={topOffer.condition}
                          freeShipping={topOffer.freeShipping}
                          installmentAmount={topOffer.installmentAmount}
                          installmentsCount={topOffer.installmentsCount}
                          installmentsInterestFree={topOffer.installmentsInterestFree}
                          listPrice={topOffer.listPrice}
                          price={topOffer.price}
                          priceVerified={topOffer.priceVerified}
                          shippingCost={topOffer.shippingCost}
                          totalFinancedPrice={topOffer.totalFinancedPrice}
                          transferPrice={topOffer.transferPrice}
                        />
                      </div>

                      <div className="text-xs">
                        <p className={`font-semibold ${topOffer.available ? "text-emerald-700" : "text-slate-500"}`}>
                          {topOffer.available ? "Disponible" : "Sin stock"}
                        </p>
                      </div>

                      <div>
                        <OutboundOfferLink
                          className="inline-flex h-10 w-full items-center justify-center rounded-lg border border-indigo-200 bg-white px-3 text-xs font-semibold text-indigo-700 shadow-sm transition hover:border-indigo-300 hover:bg-indigo-50"
                          href={offerHref}
                          itemId={item.product.slug}
                          store={topOffer.store?.slug}
                          value={topOffer.price}
                        >
                          Ver oferta →
                        </OutboundOfferLink>
                      </div>

                      <div className="min-w-0">
                        {item.product.slug && offerKey && item.detailAvailable !== false ? (
                          <TrackProductButton
                            className="h-10 !bg-gradient-to-b !from-indigo-500 !to-indigo-600 px-3 text-xs hover:!from-indigo-500 hover:!to-indigo-700 focus-visible:outline-indigo-500"
                            fullWidth
                            offerKey={offerKey}
                            productSlug={item.product.slug}
                            returnTo={returnTo}
                            trackingOverview={trackingOverview}
                          />
                        ) : (
                          <span className="inline-flex h-10 w-full items-center justify-center rounded-lg border border-slate-200 bg-slate-50 px-2 text-center text-[11px] font-medium text-slate-500">
                            No disponible
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="mt-5 flex flex-col gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs leading-5 text-slate-600">
              {recommendation?.reason ?? (offer?.available ? "Oferta disponible para consulta." : "Sin stock informado.")}
            </p>
            <div className="flex flex-col gap-1.5 sm:items-end">
              {item.product.slug && item.detailAvailable !== false ? (
                <Link
                  className="inline-flex h-11 items-center justify-center rounded-lg bg-gradient-to-b from-indigo-500 to-indigo-600 px-5 text-sm font-semibold text-white shadow-[0_8px_20px_-8px_rgba(79,70,229,0.55)] transition hover:from-indigo-500 hover:to-indigo-700"
                  href={`/producto/${item.product.slug}`}
                >
                  Ver comparación
                </Link>
              ) : offer?.productUrl ? (
                <>
                  <OutboundOfferLink
                    className="inline-flex h-11 items-center justify-center rounded-lg border border-indigo-200 bg-white px-4 text-sm font-semibold text-indigo-700 shadow-sm transition hover:bg-indigo-50"
                    href={offer.productUrl}
                    itemId={item.product.slug}
                    store={offer.store?.slug}
                    value={offer.price}
                  >
                    Ver en {offer.store?.name ?? "la tienda"} →
                  </OutboundOfferLink>
                  <p className="max-w-xs text-[11px] text-amber-800 sm:text-right">
                    {item.detailUnavailableReason ??
                      "No pudimos resolver la ficha comparativa en este momento."}
                  </p>
                </>
              ) : (
                <span className="inline-flex h-10 items-center justify-center rounded-lg border border-slate-200 px-4 text-xs font-semibold text-slate-500">
                  Ficha no disponible por ahora
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    </Card>
  );
}

export function ProgressiveSearchClient({
  correctedFrom = null,
  initialResult,
  query,
  returnTo,
  shouldFetchLive,
  trackingOverview,
}: ProgressiveSearchClientProps) {
  const [result, setResult] = useState<SearchResult>(initialResult);
  const [phase, setPhase] = useState<"idle" | "loading_core" | "loading_all">(
    shouldFetchLive ? "loading_core" : "idle",
  );
  const [liveError, setLiveError] = useState<string | null>(null);

  // Filtros y ordenamiento
  const [filtersOpenMobile, setFiltersOpenMobile] = useState(false);
  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [brandFilter, setBrandFilter] = useState("");
  const [storeFilter, setStoreFilter] = useState("");
  const [onlyInterestFree, setOnlyInterestFree] = useState(false);
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [sortBy, setSortBy] = useState<SortMode>("relevance");

  // Comparador lado a lado (hasta 3 productos)
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const fetchedQueryRef = useRef<string | null>(null);

  useEffect(() => {
    if (!shouldFetchLive || !query.trim()) return;
    if (fetchedQueryRef.current === query) return;
    fetchedQueryRef.current = query;

    const controller = new AbortController();
    const fromParam = correctedFrom ? `&from=${encodeURIComponent(correctedFrom)}` : "";
    fetch(`/api/search?q=${encodeURIComponent(query)}&scope=core${fromParam}`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as SearchResult;
      })
      .then((live) => {
        setResult((prev) => {
          // Si vivo no devolvió nada pero catálogo ya tenía resultados y vivo reportó error de DB, conservar catálogo.
          if (live.total === 0 && prev.total > 0 && live.persistenceStatus === "error") {
            return { ...prev, hasMoreStores: live.hasMoreStores };
          }
          return live;
        });
        setLiveError(null);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setLiveError(
          err instanceof Error
            ? "Mostramos los resultados guardados; no pudimos consultar todas las tiendas en vivo ahora."
            : "Error al consultar tiendas en vivo.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setPhase("idle");
      });

    return () => {
      controller.abort();
      fetchedQueryRef.current = null;
    };
  }, [correctedFrom, query, shouldFetchLive]);

  async function handleExpandAllStores() {
    if (!query.trim() || phase !== "idle") return;
    setPhase("loading_all");
    setLiveError(null);
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(query)}&scope=all`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const expanded = (await res.json()) as SearchResult;
      setResult(expanded);
    } catch {
      setLiveError("No pudimos ampliar la búsqueda a todas las tiendas en este momento.");
    } finally {
      setPhase("idle");
    }
  }

  const allItems = useMemo(
    () => [...result.exactMatches, ...result.similarMatches],
    [result.exactMatches, result.similarMatches],
  );

  const filterOptions = useMemo(() => {
    const brands = new Set<string>();
    const stores = new Map<string, string>();
    for (const item of allItems) {
      if (item.product.brand) brands.add(item.product.brand.trim());
      for (const offer of item.product.offers) {
        const slug = offer.store?.slug ?? offer.storeId;
        const name = offer.store?.name ?? slug;
        if (slug && name) stores.set(slug, name);
      }
    }
    return {
      brands: Array.from(brands).sort((a, b) => a.localeCompare(b, "es-AR")),
      stores: Array.from(stores.entries()).sort((a, b) => a[1].localeCompare(b[1], "es-AR")),
    };
  }, [allItems]);

  const applyFiltersAndSort = useMemo(() => {
    const min = minPrice ? Number(minPrice) : null;
    const max = maxPrice ? Number(maxPrice) : null;

    return (items: SearchResultItem[]) => {
      const filtered = items.filter((item) => {
        const price = item.bestOffer?.price ?? 0;
        if (min !== null && Number.isFinite(min) && price < min) return false;
        if (max !== null && Number.isFinite(max) && price > max) return false;
        if (brandFilter && (item.product.brand ?? "").trim() !== brandFilter) return false;
        if (
          storeFilter &&
          !item.product.offers.some((o) => (o.store?.slug ?? o.storeId) === storeFilter)
        ) {
          return false;
        }
        if (onlyInterestFree && !hasInterestFreeInstallments(item)) return false;
        if (onlyAvailable && !item.product.offers.some((o) => o.available)) return false;
        return true;
      });

      if (sortBy === "relevance") return filtered;
      return [...filtered].sort((a, b) => {
        if (sortBy === "price_asc") return (a.bestOffer?.price ?? Infinity) - (b.bestOffer?.price ?? Infinity);
        if (sortBy === "price_desc") return (b.bestOffer?.price ?? 0) - (a.bestOffer?.price ?? 0);
        return getItemSavingsAmount(b) - getItemSavingsAmount(a);
      });
    };
  }, [brandFilter, maxPrice, minPrice, onlyAvailable, onlyInterestFree, sortBy, storeFilter]);

  const filteredExact = useMemo(
    () => applyFiltersAndSort(result.exactMatches),
    [applyFiltersAndSort, result.exactMatches],
  );
  const filteredSimilar = useMemo(
    () => applyFiltersAndSort(result.similarMatches),
    [applyFiltersAndSort, result.similarMatches],
  );

  const activeFilterCount = [
    minPrice,
    maxPrice,
    brandFilter,
    storeFilter,
    onlyInterestFree ? "1" : "",
    onlyAvailable ? "1" : "",
    sortBy !== "relevance" ? sortBy : "",
  ].filter(Boolean).length;
  const hasActiveFilters = activeFilterCount > 0;

  const comparedItems = useMemo(
    () => allItems.filter((item) => compareIds.includes(item.product.id)).slice(0, MAX_COMPARE),
    [allItems, compareIds],
  );

  function toggleCompare(item: SearchResultItem) {
    setCompareIds((prev) =>
      prev.includes(item.product.id)
        ? prev.filter((id) => id !== item.product.id)
        : prev.length < MAX_COMPARE
          ? [...prev, item.product.id]
          : prev,
    );
  }

  function clearFilters() {
    setMinPrice("");
    setMaxPrice("");
    setBrandFilter("");
    setStoreFilter("");
    setOnlyInterestFree(false);
    setOnlyAvailable(false);
    setSortBy("relevance");
  }

  const queriedCount = result.storesQueried?.length ?? 0;
  const respondedCount = result.storesResponded?.length ?? 0;

  return (
    <div className={`space-y-8 ${comparedItems.length > 0 ? "pb-28 sm:pb-24" : ""}`}>
      {/* Barra de estado en vivo / tiendas consultadas / sinónimo / typo */}
      {query.trim() ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-100 bg-white px-4 py-3 text-xs shadow-sm">
          <div className="flex flex-wrap items-center gap-2">
            {phase !== "idle" ? (
              <span className="inline-flex items-center gap-2 rounded-full bg-indigo-50 px-3 py-1 font-semibold text-indigo-700">
                <span className="inline-block size-2 animate-pulse rounded-full bg-indigo-500" />
                {phase === "loading_core"
                  ? "Consultando tiendas en vivo..."
                  : "Ampliando búsqueda a todas las tiendas compatibles..."}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 font-semibold text-emerald-800">
                {queriedCount > 0
                  ? `${queriedCount} tienda${queriedCount === 1 ? "" : "s"} consultada${queriedCount === 1 ? "" : "s"} · ${respondedCount} con respuesta`
                  : result.scope === "catalog"
                    ? "Mostrando resultados del catálogo guardado"
                    : "Búsqueda completada"}
              </span>
            )}
            {result.sourceBreakdown ? (
              <span className="text-slate-500">
                Catálogo: {result.sourceBreakdown.catalog} · En vivo: {result.sourceBreakdown.live}
                {result.sourceBreakdown.web > 0 ? ` · Web: ${result.sourceBreakdown.web}` : ""}
              </span>
            ) : null}
            {result.appliedSynonym ? (
              <span className="rounded-full bg-violet-50 px-2.5 py-1 font-medium text-violet-700">
                Sinónimo aplicado: «{result.appliedSynonym}»
              </span>
            ) : null}
            {result.didYouMean ? (
              <Link
                className="rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 font-semibold text-indigo-700 hover:bg-indigo-100"
                href={`/buscar?q=${encodeURIComponent(result.didYouMean)}${!/^https?:\/\//i.test(query) ? `&from=${encodeURIComponent(query.slice(0, 80))}` : ""}`}
              >
                ¿Quisiste decir «{result.didYouMean}»?
              </Link>
            ) : null}
          </div>

          {result.hasMoreStores && phase === "idle" && result.scope !== "all" ? (
            <button
              className="inline-flex h-10 w-full items-center justify-center rounded-lg border border-violet-200 bg-violet-50 px-3.5 text-xs font-semibold text-violet-800 transition hover:bg-violet-100 sm:h-9 sm:w-auto"
              onClick={handleExpandAllStores}
              type="button"
            >
              Buscar en más tiendas
            </button>
          ) : null}
        </div>
      ) : null}

      {liveError ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-900">
          {liveError}
        </div>
      ) : null}

      <StatusMessage result={result} />

      {/* Filtros y ordenamiento */}
      {allItems.length > 0 ? (
        <section
          aria-label="Filtros y ordenamiento"
          className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
        >
          <div className="flex items-center justify-between gap-2 sm:hidden">
            <button
              aria-expanded={filtersOpenMobile}
              className="inline-flex h-10 flex-1 items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-800"
              onClick={() => setFiltersOpenMobile((prev) => !prev)}
              type="button"
            >
              <span>
                Filtros y orden{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
              </span>
              <span aria-hidden className="text-xs text-slate-500">
                {filtersOpenMobile ? "Ocultar ▲" : "Mostrar ▼"}
              </span>
            </button>
            {hasActiveFilters ? (
              <button
                className="h-10 rounded-lg px-2.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-50"
                onClick={clearFilters}
                type="button"
              >
                Limpiar
              </button>
            ) : null}
          </div>
          <div className={`${filtersOpenMobile ? "mt-3 grid" : "hidden sm:grid"} gap-3 sm:grid-cols-2 lg:grid-cols-6`}>
            <label className="text-xs font-medium text-slate-600">
              <span>Precio mín. (ARS)</span>
              <input
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2.5 text-sm text-slate-900"
                inputMode="numeric"
                min={0}
                onChange={(e) => setMinPrice(e.target.value)}
                placeholder="0"
                type="number"
                value={minPrice}
              />
            </label>
            <label className="text-xs font-medium text-slate-600">
              <span>Precio máx. (ARS)</span>
              <input
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2.5 text-sm text-slate-900"
                inputMode="numeric"
                min={0}
                onChange={(e) => setMaxPrice(e.target.value)}
                placeholder="Sin tope"
                type="number"
                value={maxPrice}
              />
            </label>
            <label className="text-xs font-medium text-slate-600">
              <span>Marca</span>
              <select
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-900"
                onChange={(e) => setBrandFilter(e.target.value)}
                value={brandFilter}
              >
                <option value="">Todas</option>
                {filterOptions.brands.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-600">
              <span>Tienda</span>
              <select
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-900"
                onChange={(e) => setStoreFilter(e.target.value)}
                value={storeFilter}
              >
                <option value="">Todas</option>
                {filterOptions.stores.map(([slug, name]) => (
                  <option key={slug} value={slug}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-600">
              <span>Ordenar por</span>
              <select
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-900"
                onChange={(e) => setSortBy(e.target.value as SortMode)}
                value={sortBy}
              >
                <option value="relevance">Relevancia</option>
                <option value="price_asc">Menor precio</option>
                <option value="price_desc">Mayor precio</option>
                <option value="savings_desc">Mayor ahorro</option>
              </select>
            </label>
            <div className="flex flex-col justify-end gap-1.5 text-xs">
              <label className="flex cursor-pointer items-center gap-2 font-medium text-slate-700">
                <input
                  checked={onlyInterestFree}
                  className="rounded border-slate-300 text-indigo-600"
                  onChange={(e) => setOnlyInterestFree(e.target.checked)}
                  type="checkbox"
                />
                Cuotas sin interés
              </label>
              <label className="flex cursor-pointer items-center gap-2 font-medium text-slate-700">
                <input
                  checked={onlyAvailable}
                  className="rounded border-slate-300 text-indigo-600"
                  onChange={(e) => setOnlyAvailable(e.target.checked)}
                  type="checkbox"
                />
                Solo disponibles
              </label>
            </div>
          </div>
          {hasActiveFilters ? (
            <div className="mt-3 flex justify-end border-t border-slate-100 pt-2">
              <button
                className="text-xs font-semibold text-indigo-700 hover:underline"
                onClick={clearFilters}
                type="button"
              >
                Limpiar filtros
              </button>
            </div>
          ) : null}
        </section>
      ) : null}

      {result.total === 0 && phase === "idle" && <ExploreWeb result={result} />}

      {/* Resultados exactos */}
      <section>
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-2xl font-semibold text-slate-950">Resultados exactos</h2>
          <span className="text-sm font-medium text-slate-500">
            {filteredExact.length} resultado{filteredExact.length === 1 ? "" : "s"}
          </span>
        </div>
        {filteredExact.length > 0 ? (
          <div className="space-y-6">
            {filteredExact.slice(0, MAX_EXACT_RESULTS).map((item) => (
              <ResultCard
                compared={compareIds.includes(item.product.id)}
                compareDisabled={compareIds.length >= MAX_COMPARE}
                item={item}
                key={item.product.id}
                onToggleCompare={toggleCompare}
                returnTo={returnTo}
                trackingOverview={trackingOverview}
              />
            ))}
          </div>
        ) : (
          <Card className="border-dashed border-slate-300 bg-white p-8 text-center shadow-none">
            <p className="text-base font-semibold text-slate-950">
              {phase !== "idle"
                ? "Buscando ofertas exactas en tiendas..."
                : "Sin resultados para mostrar"}
            </p>
            <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-slate-500">
              {hasActiveFilters
                ? "Ningún producto coincide con los filtros activos."
                : "No hay coincidencias exactas para esta búsqueda. Probá con un modelo, marca o categoría más específica."}
            </p>
          </Card>
        )}
      </section>

      {/* Resultados similares */}
      <section>
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-2xl font-semibold text-slate-950">Resultados similares</h2>
          <span className="text-sm font-medium text-slate-500">
            {filteredSimilar.length} resultado{filteredSimilar.length === 1 ? "" : "s"}
          </span>
        </div>
        {filteredSimilar.length > 0 ? (
          <div className="space-y-6">
            {filteredSimilar.slice(0, MAX_SIMILAR_RESULTS).map((item) => (
              <ResultCard
                compared={compareIds.includes(item.product.id)}
                compareDisabled={compareIds.length >= MAX_COMPARE}
                item={item}
                key={item.product.id}
                onToggleCompare={toggleCompare}
                returnTo={returnTo}
                trackingOverview={trackingOverview}
              />
            ))}
          </div>
        ) : (
          <Card className="border-dashed border-slate-300 bg-white p-8 text-center shadow-none">
            <p className="text-base font-semibold text-slate-950">Sin resultados para mostrar</p>
            <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-slate-500">
              No encontramos productos similares relevantes para esta búsqueda.
            </p>
          </Card>
        )}
      </section>

      {result.total > 0 && <ExploreWeb result={result} />}

      {/* Barra flotante del comparador (z-[60] para no quedar tapada por el banner de cookies z-50) */}
      {comparedItems.length > 0 ? (
        <div className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-1/2 z-[60] flex w-[calc(100%-1.5rem)] max-w-2xl -translate-x-1/2 flex-col gap-2.5 rounded-2xl border border-violet-200 bg-slate-950 px-4 py-3 text-white shadow-2xl sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 text-xs sm:text-sm">
            <span className="font-semibold text-violet-300">
              {comparedItems.length}/{MAX_COMPARE} seleccionados
            </span>
            <p className="truncate text-[11px] text-slate-300">
              {comparedItems.map((i) => i.product.name).join(" · ")}
            </p>
          </div>
          <div className="flex shrink-0 items-center justify-end gap-2">
            <button
              className="h-9 rounded-lg border border-slate-700 px-3 text-xs font-semibold text-slate-300 hover:bg-slate-800"
              onClick={() => setCompareIds([])}
              type="button"
            >
              Limpiar
            </button>
            <button
              className="h-9 flex-1 rounded-lg bg-gradient-to-r from-indigo-500 to-violet-600 px-4 text-xs font-semibold text-white hover:from-indigo-400 hover:to-violet-500 disabled:opacity-50 sm:flex-none"
              disabled={comparedItems.length < 2}
              onClick={() => setCompareOpen(true)}
              type="button"
            >
              Comparar ahora
            </button>
          </div>
        </div>
      ) : null}

      {/* Modal de comparación directa */}
      {compareOpen && comparedItems.length >= 2 ? (
        <div
          aria-modal="true"
          className="fixed inset-0 z-[70] flex items-end justify-center bg-slate-950/60 p-0 sm:items-center sm:p-4"
          role="dialog"
        >
          <div className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-t-2xl bg-white p-4 shadow-2xl sm:rounded-2xl sm:p-6">
            <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-slate-200 bg-white pb-3">
              <div>
                <h2 className="text-lg font-bold text-slate-950">Comparación directa</h2>
                <p className="text-[11px] text-slate-500 sm:hidden">Deslizá horizontalmente para ver todas las columnas.</p>
              </div>
              <button
                className="h-9 shrink-0 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                onClick={() => setCompareOpen(false)}
                type="button"
              >
                Cerrar
              </button>
            </div>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[600px] border-collapse text-left text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-slate-200">
                    <th className="w-36 py-2 pr-3 font-semibold text-slate-500">Atributo</th>
                    {comparedItems.map((item) => (
                      <th className="px-3 py-2 align-top font-semibold text-slate-950" key={item.product.id}>
                        <div className="mb-2 h-24 w-24 rounded-lg border border-slate-100 bg-slate-50 p-2">
                          <SafeProductImage
                            alt={item.product.name}
                            src={item.product.imageUrl ?? item.bestOffer?.imageUrl}
                          />
                        </div>
                        {item.product.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr>
                    <td className="py-2.5 pr-3 font-semibold text-slate-500">Mejor precio</td>
                    {comparedItems.map((item) => (
                      <td className="px-3 py-2.5 font-bold text-slate-950" key={item.product.id}>
                        {formatCurrencyARS(item.bestOffer?.price ?? 0)}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="py-2.5 pr-3 font-semibold text-slate-500">Lista / cuotas</td>
                    {comparedItems.map((item) => (
                      <td className="px-3 py-2.5" key={item.product.id}>
                        <OfferPriceMeta
                          align="left"
                          cashPrice={item.bestOffer?.cashPrice}
                          compact
                          condition={item.bestOffer?.condition}
                          freeShipping={item.bestOffer?.freeShipping}
                          installmentAmount={item.bestOffer?.installmentAmount}
                          installmentsCount={item.bestOffer?.installmentsCount}
                          installmentsInterestFree={item.bestOffer?.installmentsInterestFree}
                          listPrice={item.bestOffer?.listPrice}
                          price={item.bestOffer?.price ?? 0}
                          transferPrice={item.bestOffer?.transferPrice}
                        />
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="py-2.5 pr-3 font-semibold text-slate-500">Tiendas únicas</td>
                    {comparedItems.map((item) => {
                      const cnt = new Set(item.product.offers.filter((o) => o.available).map((o) => o.storeId)).size;
                      return (
                        <td className="px-3 py-2.5 text-slate-700" key={item.product.id}>
                          {cnt} tienda{cnt === 1 ? "" : "s"}
                        </td>
                      );
                    })}
                  </tr>
                  <tr>
                    <td className="py-2.5 pr-3 font-semibold text-slate-500">Mejor tienda</td>
                    {comparedItems.map((item) => (
                      <td className="px-3 py-2.5 text-slate-700" key={item.product.id}>
                        {item.bestOffer?.store?.name ?? "—"}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="py-2.5 pr-3 font-semibold text-slate-500">Actualizado</td>
                    {comparedItems.map((item) => (
                      <td className="px-3 py-2.5 text-slate-600" key={item.product.id}>
                        {item.bestOffer?.lastCheckedAt ? formatDate(item.bestOffer.lastCheckedAt) : "—"}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="py-2.5 pr-3 font-semibold text-slate-500">Ficha</td>
                    {comparedItems.map((item) => (
                      <td className="px-3 py-2.5" key={item.product.id}>
                        {item.product.slug && item.detailAvailable !== false ? (
                          <Link
                            className="inline-flex rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                            href={`/producto/${item.product.slug}`}
                          >
                            Ver ficha →
                          </Link>
                        ) : (
                          <span className="text-slate-400">No disponible</span>
                        )}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
